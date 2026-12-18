-- HON-137 PR 4b: tax on the single card payment (Sam, 11 Dec 2026).
--   - Checkout shows the price, the tax and the total; card and cash collect the same taxed total.
--   - The single card payment is taxed when it is prepared, with the one computation (0446's studio_sale_tax), and the
--     attempt and its sale_tax_lines row are written together. amount_cents is the taxed total, so Run charge sends
--     that total to Stripe and checks Stripe's amount against it; a retry never recomputes the tax.
--   - The app calls this only while studio_tax_active (0432) is true; while tax is off it writes the attempt as before.
--   - Split payments carry no tax of their own (their bill does) and are not touched here.
-- Order: apply after 0446, which is held. Nothing is activated: the studio_taxes rollout stays off.
-- ORDER: apply this BEFORE the application change ships; the app calls create_taxed_session_charge_attempt and appointment_sale_tax_rate while tax is active.
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regprocedure('public.studio_sale_tax(uuid,uuid,integer)') is null
     or to_regclass('public.sale_tax_lines') is null
     or to_regprocedure('public.studio_tax_active(uuid)') is null
     or not exists (select 1 from information_schema.columns
                     where table_schema = 'public' and table_name = 'payment_charge_attempts' and column_name = 'tax_settings_id') then
    raise exception '0460: an object this migration builds on is missing (apply 0446 first)' using errcode = 'check_violation';
  end if;
  if to_regprocedure('public.appointment_sale_tax_rate(uuid,uuid)') is not null
     or exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                 where n.nspname = 'public' and p.proname = 'create_taxed_session_charge_attempt') then
    raise exception '0460: a card-payment tax function already exists' using errcode = 'check_violation';
  end if;
end;
$$;

-- The rate and label studio_sale_tax would use for one visit, for the checkout display. 'assessed' with a null rate is
-- a visit with no named tax (exempt, or no tax in effect on its date); the other results are studio_sale_tax's own.
create function public.appointment_sale_tax_rate(p_studio_id uuid, p_appointment_id uuid)
returns table (result text, label text, rate_milli_pct integer)
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select t.result, t.label, t.rate_milli_pct from public.studio_sale_tax(p_studio_id, p_appointment_id, 0) t;
$$;

-- p_subtotal_cents is the owner's final price before tax. Results:
--   'created'              the attempt (and its tax line, when a named tax applies) was written;
--   'tax_timezone_missing' the studio has no time zone; 'tax_unavailable' any other reason tax cannot be worked out;
--   'amount_too_large'     the taxed total is above the session-payment ceiling;
--   'visit_billed'         the visit has a live bill: the bill records the tax, and its card payment is a split payment;
--   'exceeds_owed_balance' a live "still owes" record is owed and p_subtotal_cents is above its pre-tax amount, which
--                          would tax a tax-inclusive balance a second time.
-- Nothing is written unless the result is 'created'. A second ready attempt raises 23505 as the direct insert does.
create function public.create_taxed_session_charge_attempt(
  p_studio_id uuid, p_client_id uuid, p_appointment_id uuid, p_session_id uuid, p_practitioner_id uuid,
  p_subtotal_cents integer, p_currency text, p_client_payment_method_id uuid, p_card_authorization_signature_id uuid,
  p_stripe_account_id text, p_stripe_customer_id text, p_stripe_payment_method_id text, p_stripe_livemode boolean,
  p_internal_note text
) returns table (result text, attempt_id uuid, subtotal_cents integer, tax_cents integer, amount_cents integer)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare
  v_tax record;
  v_total integer;
  v_id uuid;
  v_bill uuid;
  v_owed integer;
begin
  if p_studio_id is null or p_appointment_id is null or p_subtotal_cents is null or p_subtotal_cents < 1 or p_subtotal_cents > 200000 then
    return query select 'tax_unavailable'::text, null::uuid, null::integer, null::integer, null::integer; return;
  end if;
  if not exists (select 1 from public.appointments a where a.id = p_appointment_id and a.studio_id = p_studio_id) then
    return query select 'tax_unavailable'::text, null::uuid, null::integer, null::integer, null::integer; return;
  end if;
  perform pg_advisory_xact_lock(public.appointment_settlement_lock_key(p_appointment_id));
  if exists (select 1 from public.visit_bills b
              where b.studio_id = p_studio_id and b.appointment_id = p_appointment_id and b.superseded_at is null) then
    return query select 'visit_billed'::text, null::uuid, null::integer, null::integer, null::integer; return;
  end if;
  select coalesce(t.subtotal_cents, t.amount_cents) into v_owed from public.appointment_settlements t
   where t.studio_id = p_studio_id and t.appointment_id = p_appointment_id and t.superseded_at is null and t.method = 'still_owes';
  if v_owed is not null and p_subtotal_cents > v_owed then
    return query select 'exceeds_owed_balance'::text, null::uuid, null::integer, null::integer, null::integer; return;
  end if;
  select * into v_tax from public.studio_sale_tax(p_studio_id, p_appointment_id, p_subtotal_cents);
  if v_tax.result = 'timezone_missing' then
    return query select 'tax_timezone_missing'::text, null::uuid, null::integer, null::integer, null::integer; return;
  end if;
  if v_tax.result not in ('off', 'assessed') then
    return query select 'tax_unavailable'::text, null::uuid, null::integer, null::integer, null::integer; return;
  end if;
  v_total := p_subtotal_cents + coalesce(v_tax.tax_cents, 0);
  if v_total > 200000 then
    return query select 'amount_too_large'::text, null::uuid, null::integer, null::integer, null::integer; return;
  end if;
  insert into public.payment_charge_attempts as a (
    studio_id, charge_reason, client_id, appointment_id, session_id, created_by_practitioner_id, amount_cents, currency, status,
    client_payment_method_id, card_authorization_signature_id, stripe_account_id, stripe_customer_id, stripe_payment_method_id,
    stripe_livemode, internal_note, tax_settings_id, tax_date, subtotal_cents, tax_cents
  ) values (
    p_studio_id, 'session_payment', p_client_id, p_appointment_id, p_session_id, p_practitioner_id, v_total, p_currency, 'ready',
    p_client_payment_method_id, p_card_authorization_signature_id, p_stripe_account_id, p_stripe_customer_id, p_stripe_payment_method_id,
    p_stripe_livemode, p_internal_note, v_tax.tax_settings_id, v_tax.tax_date, v_tax.subtotal_cents, v_tax.tax_cents
  ) returning a.id, a.visit_bill_id into v_id, v_bill;
  if v_bill is not null then
    raise exception 'create_taxed_session_charge_attempt: a billed visit takes its card payment against the bill' using errcode = '23514';
  end if;
  if v_tax.studio_tax_id is not null then
    insert into public.sale_tax_lines (studio_id, sale_kind, sale_id, service_id, studio_tax_id, label, rate_milli_pct, pricing_mode, tax_date, taxable_cents, tax_cents)
    values (p_studio_id, 'charge_attempt', v_id, v_tax.service_id, v_tax.studio_tax_id, v_tax.label, v_tax.rate_milli_pct, v_tax.pricing_mode, v_tax.tax_date,
            p_subtotal_cents, v_tax.tax_cents);
  end if;
  return query select 'created'::text, v_id, v_tax.subtotal_cents, v_tax.tax_cents, v_total;
end;
$$;

revoke all privileges on function public.appointment_sale_tax_rate(uuid, uuid) from public, anon, authenticated, service_role;
revoke all privileges on function public.create_taxed_session_charge_attempt(uuid, uuid, uuid, uuid, uuid, integer, text, uuid, uuid, text, text, text, boolean, text)
  from public, anon, authenticated, service_role;
grant execute on function public.appointment_sale_tax_rate(uuid, uuid) to service_role;
grant execute on function public.create_taxed_session_charge_attempt(uuid, uuid, uuid, uuid, uuid, integer, text, uuid, uuid, text, text, text, boolean, text)
  to service_role;

do $$
declare
  f text;
  r text;
begin
  foreach f in array array[
      'public.appointment_sale_tax_rate(uuid,uuid)',
      'public.create_taxed_session_charge_attempt(uuid,uuid,uuid,uuid,uuid,integer,text,uuid,uuid,text,text,text,boolean,text)'] loop
    foreach r in array array['public', 'anon', 'authenticated'] loop
      if has_function_privilege(r, f, 'execute') then
        raise exception '0460: % can execute %', r, f using errcode = '55000';
      end if;
    end loop;
    if not has_function_privilege('service_role', f, 'execute') then
      raise exception '0460: service_role cannot execute %', f using errcode = '55000';
    end if;
  end loop;
end;
$$;

commit;
