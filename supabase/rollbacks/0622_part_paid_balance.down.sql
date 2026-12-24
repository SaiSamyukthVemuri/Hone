-- Reverses 0622. Deploy the application without balance collection first. It refuses while any balance bill exists: removing
-- the link would leave a bill beside a recorded payment with nothing saying they are one visit's money.
begin;
set local lock_timeout = '5s';
do $$
begin
  if exists (select 1 from public.visit_bills b where b.opening_settlement_id is not null) then
    raise exception '0622 rollback: balance bills exist, so this cannot be reversed without losing financial history' using errcode = '55000';
  end if;
end;
$$;

create or replace function public.record_visit_external_payment(
  p_studio_id uuid, p_appointment_id uuid, p_method text, p_amount_cents integer, p_submission_id uuid, p_note text
) returns table (result text, payment_id uuid, state text)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare
  actor uuid;
  v_bill public.visit_bills%rowtype;
  v_country text;
  v_note text := nullif(btrim(p_note), '');
  v_state text;
  v_refusal text;
  v_prior public.visit_external_payments%rowtype;
  v_id uuid;
begin
  actor := public.session_actor_practitioner(p_studio_id);
  if not public.is_studio_owner(p_studio_id) then
    return query select 'not_owner'::text, null::uuid, null::text; return;
  end if;
  if p_appointment_id is null or p_submission_id is null
     or p_method is null or p_method not in ('paid_cash', 'paid_e_transfer', 'paid_other_external')
     or p_amount_cents is null or p_amount_cents not between 1 and 200000
     or (v_note is not null and length(v_note) > 500) then
    return query select 'invalid_input'::text, null::uuid, null::text; return;
  end if;
  if not public.platform_rollout_enabled_for('split_payments', p_studio_id) then
    return query select 'split_payments_off'::text, null::uuid, null::text; return;
  end if;
  if not exists (select 1 from public.appointments a where a.id = p_appointment_id and a.studio_id = p_studio_id) then
    return query select 'not_found'::text, null::uuid, null::text; return;
  end if;
  perform pg_advisory_xact_lock(public.appointment_settlement_lock_key(p_appointment_id));
  -- A repeated submit (double click, retry, lost response) returns the first row and writes nothing.
  select * into v_prior from public.visit_external_payments e where e.studio_id = p_studio_id and e.submission_id = p_submission_id;
  if found then
    if v_prior.appointment_id is distinct from p_appointment_id or v_prior.method is distinct from p_method or v_prior.amount_cents is distinct from p_amount_cents then
      return query select 'submission_reused'::text, null::uuid, null::text; return;
    end if;
    return query select 'already_recorded'::text, v_prior.id, v_prior.state; return;
  end if;
  select * into v_bill from public.visit_bills b where b.studio_id = p_studio_id and b.appointment_id = p_appointment_id and b.superseded_at is null;
  if not found then
    return query select 'no_bill'::text, null::uuid, null::text; return;
  end if;
  select j.payment_country into v_country from public.studio_payment_jurisdictions j where j.studio_id = p_studio_id for share;
  if p_method = 'paid_e_transfer' and v_country = 'US' then
    return query select 'method_unavailable'::text, null::uuid, null::text; return;   -- 0224: a US studio records paid_other_external
  end if;
  v_refusal := public.visit_payment_refusal(p_studio_id, p_appointment_id, p_amount_cents);
  if v_refusal is not null then
    return query select v_refusal, null::uuid, null::text; return;
  end if;
  v_state := case when p_method = 'paid_cash' then 'confirmed' else 'pending_confirmation' end;
  insert into public.visit_external_payments as e (studio_id, appointment_id, bill_id, method, amount_cents, currency, state, submission_id,
                                                   recorded_by_practitioner_id, confirmed_by_practitioner_id, note)
  values (p_studio_id, p_appointment_id, v_bill.id, p_method, p_amount_cents, v_bill.currency, v_state, p_submission_id, actor,
          case when v_state = 'confirmed' then actor end, v_note)
  returning e.id into v_id;
  return query select 'recorded'::text, v_id, v_state;
end;
$$;

create or replace function public.request_payment_refund(
  p_studio_id uuid, p_appointment_id uuid, p_attempt_id uuid, p_external_payment_id uuid,
  p_amount_cents integer, p_kind text, p_reason text, p_submission_id uuid
) returns table (result text, refund_id uuid, status text, bill_id uuid)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare
  actor uuid;
  v_reason text := nullif(btrim(p_reason), '');
  v_ccy text;
  v_appt uuid;
  v_refundable integer;
  v_bill public.visit_bills%rowtype;
  v_new_bill uuid;
  v_status text;
  v_prior public.payment_refunds%rowtype;
  v_id uuid;
  v_reversed integer;
begin
  actor := public.session_actor_practitioner(p_studio_id);
  if not public.is_studio_owner(p_studio_id) then
    return query select 'not_owner'::text, null::uuid, null::text, null::uuid; return;
  end if;
  if p_appointment_id is null or p_submission_id is null or (p_attempt_id is null) = (p_external_payment_id is null)
     or p_amount_cents is null or p_amount_cents not between 1 and 200000
     or p_kind is null or p_kind not in ('price_reduction', 'payment_reversal')
     or v_reason is null or length(v_reason) > 500 then
    return query select 'invalid_input'::text, null::uuid, null::text, null::uuid; return;
  end if;
  if not public.platform_rollout_enabled_for('split_payments', p_studio_id) then
    return query select 'split_payments_off'::text, null::uuid, null::text, null::uuid; return;
  end if;
  perform pg_advisory_xact_lock(public.appointment_settlement_lock_key(p_appointment_id));
  select * into v_prior from public.payment_refunds r where r.studio_id = p_studio_id and r.submission_id = p_submission_id;
  if found then
    if v_prior.amount_cents is distinct from p_amount_cents or v_prior.appointment_id is distinct from p_appointment_id
       or v_prior.attempt_id is distinct from p_attempt_id or v_prior.external_payment_id is distinct from p_external_payment_id then
      return query select 'submission_reused'::text, null::uuid, null::text, null::uuid; return;
    end if;
    return query select 'already_requested'::text, v_prior.id, v_prior.status, v_prior.reduced_bill_id; return;
  end if;
  select * into v_bill from public.visit_bills b where b.studio_id = p_studio_id and b.appointment_id = p_appointment_id and b.superseded_at is null;
  if not found then
    return query select 'no_bill'::text, null::uuid, null::text, null::uuid; return;
  end if;
  if p_attempt_id is not null then
    select a.appointment_id, a.currency into v_appt, v_ccy from public.payment_charge_attempts a
     where a.id = p_attempt_id and a.studio_id = p_studio_id and a.status = 'succeeded' and a.visit_bill_id is not null;
  else
    select e.appointment_id, e.currency into v_appt, v_ccy from public.visit_external_payments e
     where e.id = p_external_payment_id and e.studio_id = p_studio_id and e.state = 'confirmed';
  end if;
  if not found or v_appt is distinct from p_appointment_id then
    return query select 'payment_not_refundable'::text, null::uuid, null::text, null::uuid; return;
  end if;
  if p_attempt_id is not null and exists (select 1 from public.payment_refund_reviews v where v.attempt_id = p_attempt_id and v.resolved_at is null) then
    return query select 'review_open'::text, null::uuid, null::text, null::uuid; return;
  end if;
  v_refundable := public.payment_refundable_cents(p_attempt_id, p_external_payment_id);
  if v_refundable is null or p_amount_cents > v_refundable then
    return query select 'exceeds_refundable'::text, null::uuid, null::text, null::uuid; return;
  end if;
  if p_kind = 'price_reduction' then
    if p_amount_cents > v_bill.total_cents then
      return query select 'exceeds_bill'::text, null::uuid, null::text, null::uuid; return;
    end if;
    v_new_bill := public.visit_bill_supersede(p_studio_id, p_appointment_id, v_bill.total_cents - p_amount_cents, v_reason, actor);
    if v_bill.tax_settings_id is not null then
      select v_bill.tax_cents - b.tax_cents into v_reversed from public.visit_bills b where b.id = v_new_bill;
    end if;
  end if;
  v_status := case when p_attempt_id is not null then 'pending_stripe' else 'succeeded' end;
  insert into public.payment_refunds as r (studio_id, appointment_id, attempt_id, external_payment_id, amount_cents, currency, kind, reason, status,
                                           reduced_bill_id, submission_id, requested_by_practitioner_id, confirmed_by_practitioner_id, reversed_tax_cents)
  values (p_studio_id, p_appointment_id, p_attempt_id, p_external_payment_id, p_amount_cents, v_ccy, p_kind, v_reason, v_status,
          v_new_bill, p_submission_id, actor, case when p_external_payment_id is not null then actor end, v_reversed)
  returning r.id into v_id;
  return query select 'requested'::text, v_id, v_status, v_new_bill;
end;
$$;

create or replace function public.appointment_has_blocking_settlement(
  p_studio_id uuid,
  p_appointment_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select exists (
    select 1
      from public.appointment_settlements t
     where t.studio_id = p_studio_id
       and t.appointment_id = p_appointment_id
       and t.superseded_at is null
       and t.method in (
         'paid_cash',
         'paid_e_transfer',
         'paid_other_external',
         'waived'
       )
  );
$$;

create or replace function public.payment_receipt_snapshot(p_studio_id uuid, p_source text, p_payment_id uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp
as $$
declare
  v_appointment uuid; v_method text; v_amount integer; v_currency text; v_paid_at timestamptz;
  v_sale_kind text; v_sale_id uuid; v_settings uuid; v_subtotal integer; v_tax integer; v_tax_date date;
  v_tax_scope text := 'payment';
  v_bill_id uuid; v_bill_total integer; v_fee integer; v_client uuid; v_found boolean := false;
  v_out jsonb;
begin
  if p_source = 'charge_attempt' then
    select true, a.client_id, a.appointment_id, 'card', a.amount_cents, a.currency, a.charged_at,
           case when b.id is not null then 'visit_bill' else 'charge_attempt' end, coalesce(b.id, a.id),
           coalesce(b.tax_settings_id, a.tax_settings_id), coalesce(b.subtotal_cents, a.subtotal_cents),
           coalesce(b.tax_cents, a.tax_cents), coalesce(b.tax_date, a.tax_date),
           case when b.id is not null then 'visit_bill' else 'payment' end, b.id, b.total_cents
      into v_found, v_client, v_appointment, v_method, v_amount, v_currency, v_paid_at, v_sale_kind, v_sale_id, v_settings, v_subtotal, v_tax, v_tax_date, v_tax_scope,
           v_bill_id, v_bill_total
    from public.payment_charge_attempts a
    left join public.visit_bills b on b.id = a.visit_bill_id and b.studio_id = a.studio_id
    where a.id = p_payment_id and a.studio_id = p_studio_id;
  elsif p_source = 'visit_external_payment' then
    select true, e.appointment_id, e.method, e.amount_cents, e.currency, coalesce(e.confirmed_at, e.recorded_at),
           'visit_bill', b.id, b.tax_settings_id, b.subtotal_cents, b.tax_cents, b.tax_date, 'visit_bill', b.id, b.total_cents
      into v_found, v_appointment, v_method, v_amount, v_currency, v_paid_at, v_sale_kind, v_sale_id, v_settings, v_subtotal, v_tax, v_tax_date, v_tax_scope,
           v_bill_id, v_bill_total
    from public.visit_external_payments e
    left join public.visit_bills b on b.id = e.bill_id and b.studio_id = e.studio_id
    where e.id = p_payment_id and e.studio_id = p_studio_id;
  elsif p_source = 'settlement' then
    -- A waiver whose fee was set to $0.00 keeps the booked fee it forgave in reference_fee_cents.
    select true, t.appointment_id, t.method, t.amount_cents, t.currency, t.recorded_at,
           'settlement', t.id, t.tax_settings_id, t.subtotal_cents, t.tax_cents, t.tax_date,
           case when t.method = 'waived' then coalesce(nullif(t.quoted_amount_cents, 0), t.reference_fee_cents, t.quoted_amount_cents) end
      into v_found, v_appointment, v_method, v_amount, v_currency, v_paid_at, v_sale_kind, v_sale_id, v_settings, v_subtotal, v_tax, v_tax_date,
           v_fee
    from public.appointment_settlements t
    where t.id = p_payment_id and t.studio_id = p_studio_id;
  end if;
  if not coalesce(v_found, false) then return null; end if;
  if v_client is null then
    select ap.client_id into v_client from public.appointments ap where ap.id = v_appointment and ap.studio_id = p_studio_id;
  end if;
  if v_client is null then return null; end if;
  if v_method = 'waived' then v_tax := null; v_subtotal := null; v_settings := null; end if;

  select jsonb_build_object(
    'v', '1',
    'source', p_source,
    'method', v_method,
    'currency', v_currency,
    'amount_paid_cents', case when v_method = 'waived' then 0 else v_amount end,
    'waived_cents', case when v_method = 'waived' then v_amount end,
    'fee_cents', v_fee,
    'paid_at', v_paid_at,
    'tax_scope', v_tax_scope,
    'bill', case when v_bill_id is not null then jsonb_build_object('id', v_bill_id, 'total_cents', v_bill_total) end,
    'subtotal_cents', v_subtotal,
    'tax_cents', v_tax,
    'tax_date', v_tax_date,
    'tax_registration', (select nullif(btrim(ts.registration_number), '') from public.studio_tax_settings ts
                          where ts.id = v_settings and ts.studio_id = p_studio_id),
    'tax_lines', coalesce((select jsonb_agg(jsonb_build_object('label', l.label, 'rate_milli_pct', l.rate_milli_pct,
                                                               'tax_cents', l.tax_cents) order by l.id)
                           from public.sale_tax_lines l
                           where v_tax > 0 and l.studio_id = p_studio_id and l.sale_kind = v_sale_kind and l.sale_id = v_sale_id),
                          '[]'::jsonb),
    'appointment_id', ap.id,
    'appointment_starts_at', ap.starts_at,
    'service_name', sv.name,
    'client_id', c.id,
    'client_name', c.name,
    'client_preferred_name', c.preferred_name,
    'studio', jsonb_build_object('name', st.name, 'legal_entity_name', st.legal_entity_name, 'address', st.address,
                                 'postcare_contact_email', st.postcare_contact_email, 'owner_email', st.owner_email,
                                 'timezone', coalesce(nullif(btrim(st.timezone), ''), 'America/Toronto'))
  ) into v_out
  from public.studios st
  join public.clients c on c.id = v_client and c.studio_id = st.id
  left join public.appointments ap on ap.id = v_appointment and ap.studio_id = st.id
  left join public.services sv on sv.id = ap.service_id and sv.studio_id = st.id
  where st.id = p_studio_id;
  return v_out;
end;
$$;

create or replace function public.preserve_settlement_fee_adjustment() returns trigger
language plpgsql set search_path = pg_catalog, pg_temp as $$
declare
  previous public.appointment_settlements%rowtype;
  v_amount integer;
begin
  if tg_op = 'UPDATE' then
    if new.reference_fee_cents is distinct from old.reference_fee_cents
       or new.fee_adjustment_reason is distinct from old.fee_adjustment_reason then
      raise exception 'Settlement fee evidence is immutable' using errcode = 'check_violation';
    end if;
  elsif new.supersedes_id is not null then
    select * into previous from public.appointment_settlements
      where id = new.supersedes_id and studio_id = new.studio_id and appointment_id = new.appointment_id;
    if previous.reference_fee_cents is not null then
      new.reference_fee_cents := previous.reference_fee_cents;
      new.fee_adjustment_reason := previous.fee_adjustment_reason;
      if previous.method = 'waived' and previous.quoted_amount_cents = 0 and new.method <> 'waived' then
        new.quoted_amount_cents := previous.reference_fee_cents;
      else
        new.quoted_amount_cents := previous.quoted_amount_cents;
      end if;
      v_amount := coalesce(new.subtotal_cents, new.amount_cents);
      if v_amount <= 0
         or (new.method <> 'waived' and v_amount > new.quoted_amount_cents)
         or (new.method = 'still_owes' and v_amount <> new.quoted_amount_cents)
         or (new.method = 'waived' and v_amount <> coalesce(nullif(new.quoted_amount_cents, 0), previous.reference_fee_cents)) then
        raise exception 'settlement_adjusted_amount_invalid' using errcode = 'check_violation';
      end if;
    end if;
  end if;
  return new;
end;
$$;

drop function if exists public.ensure_visit_balance_bill(uuid, uuid, integer, boolean);
drop function if exists public.visit_takes_bill_payments(uuid, uuid);
drop trigger if exists visit_bills_opening_guard_trg on public.visit_bills;
drop function if exists public.visit_bills_opening_guard();
drop index if exists public.visit_bills_opening_settlement_idx;
alter table public.visit_bills drop constraint if exists visit_bills_opening_settlement_fk;
alter table public.visit_bills drop column if exists opening_settlement_id;
commit;
