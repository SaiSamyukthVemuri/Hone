-- Rollback of 0523 (QA-P23-01). REFUSES while any charge attempt records a booked price or an adjustment reason,
-- because dropping those columns would delete history (Sam: preserve historical records). Otherwise it drops the
-- 16-argument create_taxed_session_charge_attempt, both triggers and the two columns, restores ensure_visit_bill and
-- record_adjusted_appointment_settlement to their 0446 bodies byte for byte, restates their grants and drops the helper.
-- Deploy an application that does not use 0523 before reversing. Writes no data.
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regprocedure('public.adjustment_reason_is_meaningful(text)') is null then
    raise exception '0523 rollback: 0523 is not applied; refusing' using errcode = '55000';
  end if;
end;
$$;
do $$
begin
  if exists (select 1 from public.payment_charge_attempts where adjustment_reason is not null or reference_amount_cents is not null) then
    raise exception 'A charge attempt records a booked price or an adjustment reason under 0523; reversing would delete that history. Refusing.'
      using errcode = '55000';
  end if;
end;
$$;
do $$
begin
  if (select md5(p.prosrc) from pg_proc p where p.oid = 'public.ensure_visit_bill(uuid,uuid,integer,text,boolean)'::regprocedure) <> 'fe9d4dafa818ac5fc44ebca89f2092aa' then
    raise exception '0523 rollback: ensure_visit_bill is not the 0523 body; refusing' using errcode = 'check_violation';
  end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = 'public.record_adjusted_appointment_settlement(uuid,uuid,text,integer,text,boolean,integer,integer,text)'::regprocedure) <> 'e722fa760f0f051b77192e961bad41bf' then
    raise exception '0523 rollback: record_adjusted_appointment_settlement is not the 0523 body; refusing' using errcode = 'check_violation';
  end if;
end;
$$;

drop function public.create_taxed_session_charge_attempt(uuid, uuid, uuid, uuid, uuid, integer, text, uuid, uuid, text, text, text, boolean, text, integer, text);
drop trigger payment_charge_attempts_adjustment_reason_immutable_trg on public.payment_charge_attempts;
drop trigger payment_charge_attempts_adjustment_reason_guard_trg on public.payment_charge_attempts;
drop function public.payment_charge_attempts_adjustment_reason_immutable();
drop function public.payment_charge_attempts_adjustment_reason_guard();
alter table public.payment_charge_attempts
  drop column adjustment_reason,
  drop column reference_amount_cents;

create or replace function public.ensure_visit_bill(
  p_studio_id uuid, p_appointment_id uuid, p_final_cents integer, p_fee_adjustment_reason text, p_livemode boolean
) returns table (result text, bill_id uuid, total_cents integer, currency text)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare
  actor uuid;
  v_status text;
  v_quote integer;
  v_total integer;
  v_ccy text;
  v_reason text := nullif(btrim(p_fee_adjustment_reason), '');
  v_new uuid;
  v_live public.visit_bills%rowtype;
  v_tax record;
begin
  actor := public.session_actor_practitioner(p_studio_id);
  if not public.is_studio_owner(p_studio_id) then
    return query select 'not_owner'::text, null::uuid, null::integer, null::text; return;
  end if;
  if p_appointment_id is null or (p_final_cents is not null and p_final_cents not between 0 and 200000)
     or (v_reason is not null and length(v_reason) > 200) then
    return query select 'invalid_input'::text, null::uuid, null::integer, null::text; return;
  end if;
  if not public.platform_rollout_enabled_for('split_payments', p_studio_id) then
    return query select 'split_payments_off'::text, null::uuid, null::integer, null::text; return;
  end if;
  select a.status into v_status from public.appointments a where a.id = p_appointment_id and a.studio_id = p_studio_id;
  if not found then
    return query select 'not_found'::text, null::uuid, null::integer, null::text; return;
  end if;
  perform pg_advisory_xact_lock(public.appointment_settlement_lock_key(p_appointment_id));
  select * into v_live from public.visit_bills b where b.studio_id = p_studio_id and b.appointment_id = p_appointment_id and b.superseded_at is null;
  if found then
    return query select 'exists'::text, v_live.id, v_live.total_cents, v_live.currency; return;
  end if;
  select a.status into v_status from public.appointments a where a.id = p_appointment_id and a.studio_id = p_studio_id for share;
  if v_status is distinct from 'completed' then
    return query select 'not_completed'::text, null::uuid, null::integer, null::text; return;
  end if;
  if exists (select 1 from public.appointment_settlements s where s.studio_id = p_studio_id and s.appointment_id = p_appointment_id and s.superseded_at is null) then
    return query select 'already_settled'::text, null::uuid, null::integer, null::text; return;
  end if;
  if public.appointment_has_live_card_money(p_studio_id, p_appointment_id, coalesce(p_livemode, true)) then
    return query select 'card_payment_exists'::text, null::uuid, null::integer, null::text; return;
  end if;
  if exists (
    select 1 from public.payment_charge_attempts a
      left join public.sessions s on s.id = a.session_id and s.studio_id = a.studio_id
     where a.studio_id = p_studio_id and a.charge_reason = 'session_payment' and a.status = 'ready' and a.visit_bill_id is null
       and coalesce(a.appointment_id, s.appointment_id) = p_appointment_id
  ) then
    return query select 'card_attempt_prepared'::text, null::uuid, null::integer, null::text; return;
  end if;
  v_quote := public.appointment_quoted_amount_cents(p_studio_id, p_appointment_id);
  if v_quote is null then
    return query select 'price_missing'::text, null::uuid, null::integer, null::text; return;
  end if;
  v_total := coalesce(p_final_cents, v_quote);
  if v_total is distinct from v_quote then
    if v_reason is null or v_quote not between 1 and 200000 then
      return query select 'invalid_input'::text, null::uuid, null::integer, null::text; return;
    end if;
  elsif v_reason is not null then
    v_reason := null;
  end if;
  select j.payment_currency into v_ccy from public.studio_payment_jurisdictions j where j.studio_id = p_studio_id for share;
  if not found then
    return query select 'payment_jurisdiction_missing'::text, null::uuid, null::integer, null::text; return;
  end if;
  -- v_total is the pre-tax subtotal: the quote, or the owner's adjusted price. Split card and cash portions pay the
  -- bill's taxed total, so they carry no tax of their own.
  select * into v_tax from public.studio_sale_tax(p_studio_id, p_appointment_id, v_total);
  if v_tax.result = 'timezone_missing' then
    return query select 'tax_timezone_missing'::text, null::uuid, null::integer, null::text; return;
  end if;
  if v_tax.result not in ('off', 'assessed') then
    return query select 'tax_unavailable'::text, null::uuid, null::integer, null::text; return;
  end if;
  if v_total + coalesce(v_tax.tax_cents, 0) > 200000 then
    return query select 'invalid_input'::text, null::uuid, null::integer, null::text; return;
  end if;
  insert into public.visit_bills as b (studio_id, appointment_id, currency, total_cents, reference_fee_cents, fee_adjustment_reason, created_by_practitioner_id,
                                       tax_settings_id, tax_date, subtotal_cents, tax_cents)
  values (p_studio_id, p_appointment_id, v_ccy, v_total + coalesce(v_tax.tax_cents, 0), case when v_total is distinct from v_quote then v_quote end, v_reason, actor,
          v_tax.tax_settings_id, v_tax.tax_date, v_tax.subtotal_cents, v_tax.tax_cents)
  returning b.id into v_new;
  if v_tax.studio_tax_id is not null then
    insert into public.sale_tax_lines (studio_id, sale_kind, sale_id, service_id, studio_tax_id, label, rate_milli_pct, pricing_mode, tax_date, taxable_cents, tax_cents)
    values (p_studio_id, 'visit_bill', v_new, v_tax.service_id, v_tax.studio_tax_id, v_tax.label, v_tax.rate_milli_pct, v_tax.pricing_mode, v_tax.tax_date,
            v_total, v_tax.tax_cents);
  end if;
  return query select 'created'::text, v_new, v_total + coalesce(v_tax.tax_cents, 0), v_ccy;
end;
$$;

create or replace function public.record_adjusted_appointment_settlement(
  p_studio_id uuid, p_appointment_id uuid, p_method text, p_amount_cents integer,
  p_note text, p_livemode boolean, p_reference_fee_cents integer,
  p_final_fee_cents integer, p_fee_adjustment_reason text
) returns table (result text, settlement_id uuid, recorded_at timestamptz)
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  actor uuid;
  visit_status text;
  baseline integer;
  reason text := nullif(btrim(p_fee_adjustment_reason), '');
  internal_note text := nullif(btrim(p_note), '');
  existing public.appointment_settlements%rowtype;
  v_tax record;
  v_id uuid;
  v_at timestamptz;
begin
  actor := public.session_actor_practitioner(p_studio_id);
  if not public.is_studio_owner(p_studio_id) then
    return query select 'not_owner'::text, null::uuid, null::timestamptz;
    return;
  end if;
  if p_appointment_id is null or p_method is null
     or p_method not in ('paid_cash','paid_e_transfer','paid_other_external','still_owes','waived')
     or p_reference_fee_cents is null or p_reference_fee_cents not between 1 and 200000
     or p_final_fee_cents is null or p_final_fee_cents not between 0 and 200000
     or p_reference_fee_cents = p_final_fee_cents
     or reason is null or length(reason) > 200 or length(internal_note) > 500
     or p_amount_cents is null or p_amount_cents not between 1 and 200000
     or (p_method = 'waived' and p_amount_cents <> coalesce(nullif(p_final_fee_cents, 0), p_reference_fee_cents)) then
    return query select 'invalid_input'::text, null::uuid, null::timestamptz;
    return;
  end if;
  select a.status into visit_status from public.appointments a
   where a.id = p_appointment_id and a.studio_id = p_studio_id;
  if not found then
    return query select 'not_found'::text, null::uuid, null::timestamptz;
    return;
  end if;
  perform pg_advisory_xact_lock(public.appointment_settlement_lock_key(p_appointment_id));
  select a.status into visit_status from public.appointments a
   where a.id = p_appointment_id and a.studio_id = p_studio_id for share;
  if visit_status is distinct from 'completed' then
    return query select 'not_completed'::text, null::uuid, null::timestamptz;
    return;
  end if;
  select * into existing from public.appointment_settlements s
   where s.studio_id = p_studio_id and s.appointment_id = p_appointment_id and s.superseded_at is null;
  if found then
    return query select 'already_settled'::text, existing.id, existing.recorded_at;
    return;
  end if;
  if public.appointment_has_live_card_money(p_studio_id, p_appointment_id, coalesce(p_livemode, true)) then
    return query select 'card_payment_exists'::text, null::uuid, null::timestamptz;
    return;
  end if;
  baseline := public.appointment_quoted_amount_cents(p_studio_id, p_appointment_id);
  if baseline is distinct from p_reference_fee_cents then
    return query select 'fee_changed'::text, null::uuid, null::timestamptz;
    return;
  end if;
  if p_method <> 'waived' then
    select * into v_tax from public.studio_sale_tax_from_collected(p_studio_id, p_appointment_id, p_amount_cents);
    if v_tax.result = 'timezone_missing' then
      return query select 'tax_timezone_missing'::text, null::uuid, null::timestamptz;
      return;
    end if;
    if v_tax.result not in ('off', 'assessed') then
      return query select 'tax_unavailable'::text, null::uuid, null::timestamptz;
      return;
    end if;
    -- 0381's checks against the agreed fee, on the pre-tax part of the amount: it is the agreed fee that is taxed.
    if coalesce(v_tax.subtotal_cents, p_amount_cents) > p_final_fee_cents
       or (p_method = 'still_owes' and coalesce(v_tax.subtotal_cents, p_amount_cents) <> p_final_fee_cents) then
      return query select 'invalid_input'::text, null::uuid, null::timestamptz;
      return;
    end if;
  else
    select * into v_tax from (values ('off'::text, null::uuid, null::date, null::uuid, null::integer, null::integer, null::uuid, null::text, null::integer, null::text))
      as x (result, tax_settings_id, tax_date, service_id, subtotal_cents, tax_cents, studio_tax_id, label, rate_milli_pct, pricing_mode);
  end if;
  perform public.retire_ready_card_attempts(p_studio_id, p_appointment_id, actor);
  insert into public.appointment_settlements as s (
    studio_id, appointment_id, method, amount_cents, quoted_amount_cents,
    recorded_by_practitioner_id, note, reference_fee_cents, fee_adjustment_reason,
    tax_settings_id, tax_date, subtotal_cents, tax_cents
  ) values (
    p_studio_id, p_appointment_id, p_method, p_amount_cents, p_final_fee_cents,
    actor, internal_note, baseline, reason,
    v_tax.tax_settings_id, v_tax.tax_date, v_tax.subtotal_cents, v_tax.tax_cents
  ) returning s.id, s.recorded_at into v_id, v_at;
  if p_method <> 'waived' and v_tax.studio_tax_id is not null then
    insert into public.sale_tax_lines (studio_id, sale_kind, sale_id, service_id, studio_tax_id, label, rate_milli_pct, pricing_mode, tax_date, taxable_cents, tax_cents)
    values (p_studio_id, 'settlement', v_id, v_tax.service_id, v_tax.studio_tax_id, v_tax.label, v_tax.rate_milli_pct, v_tax.pricing_mode, v_tax.tax_date,
            v_tax.subtotal_cents, v_tax.tax_cents);
  end if;
  return query select 'recorded'::text, v_id, v_at;
end;
$$;

-- Both signatures are unchanged, so `create or replace` keeps their ACLs; restated so this file states the final posture.
revoke all privileges on function public.ensure_visit_bill(uuid, uuid, integer, text, boolean) from public, anon, authenticated, service_role;
revoke all privileges on function public.record_adjusted_appointment_settlement(uuid, uuid, text, integer, text, boolean, integer, integer, text)
  from public, anon, authenticated, service_role;
grant execute on function public.ensure_visit_bill(uuid, uuid, integer, text, boolean) to authenticated;
grant execute on function public.record_adjusted_appointment_settlement(uuid, uuid, text, integer, text, boolean, integer, integer, text) to authenticated;

drop function public.adjustment_reason_is_meaningful(text);

do $$
begin
  if (select md5(p.prosrc) from pg_proc p where p.oid = 'public.ensure_visit_bill(uuid,uuid,integer,text,boolean)'::regprocedure) <> 'db1a3bcd341dc3dcca4daa47f414d297'
     or (select md5(p.prosrc) from pg_proc p where p.oid = 'public.record_adjusted_appointment_settlement(uuid,uuid,text,integer,text,boolean,integer,integer,text)'::regprocedure) <> '4d6fc4d765982e0760e07c82db89171b' then
    raise exception '0523 rollback: a command body after restore is not the 0446 body' using errcode = 'check_violation';
  end if;
end;
$$;

commit;
