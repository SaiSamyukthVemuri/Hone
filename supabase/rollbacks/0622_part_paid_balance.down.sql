-- Reverses 0622. Deploy the application without balance collection first. It refuses while any balance bill exists: removing
-- the link would leave a bill beside a recorded payment with nothing saying they are one visit's money.
begin;
set local lock_timeout = '5s';
do $$
begin
  if exists (select 1 from public.visit_bills b where b.opening_settlement_id is not null) then
    raise exception '0622 rollback: balance bills exist, so this cannot be reversed without losing financial history' using errcode = '55000';
  end if;
  if exists (select 1 from public.appointment_settlements s where s.received_at is not null)
     or exists (select 1 from public.visit_external_payments e where e.corrects_payment_id is not null or (e.state = 'voided' and e.confirmed_at is not null)) then
    raise exception '0622 rollback: corrected payments exist, so this cannot be reversed without losing financial history' using errcode = '55000';
  end if;
  if exists (select 1 from public.payment_charge_attempts where amount_cents > 200000)
     or exists (select 1 from public.appointment_settlements where greatest(amount_cents, quoted_amount_cents, reference_fee_cents) > 200000)
     or exists (select 1 from public.visit_bills where greatest(total_cents, reference_fee_cents) > 200000)
     or exists (select 1 from public.visit_external_payments where amount_cents > 200000)
     or exists (select 1 from public.payment_refunds where amount_cents > 200000)
     or exists (select 1 from public.payment_refund_reviews where amount_cents > 200000)
     or exists (select 1 from public.sale_tax_lines where taxable_cents > 200000) then
    raise exception '0622 rollback: amounts above $2,000 exist, so the old limit cannot come back' using errcode = '55000';
  end if;
end;
$$;

do $$
declare
  f record;
  v_names text[] := array[
    'create_taxed_session_charge_attempt', 'ensure_visit_bill', 'finish_payment_refund',
    'flag_payment_refund_review', 'record_adjusted_appointment_settlement', 'record_appointment_settlement',
    'record_visit_external_payment', 'request_payment_refund', 'supersede_appointment_settlement',
    'waive_appointment_fee'];
  v_done integer := 0;
begin
  for f in select p.oid, p.proname from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = any (v_names) loop
    if position('99999999' in pg_get_functiondef(f.oid)) = 0 then
      raise exception '0622: % does not hold the limit this changes', f.proname using errcode = '55000';
    end if;
    execute replace(pg_get_functiondef(f.oid), '99999999', '200000');
    v_done := v_done + 1;
  end loop;
  if v_done <> cardinality(v_names) then
    raise exception '0622: expected % functions with the limit, found %', cardinality(v_names), v_done using errcode = '55000';
  end if;
end;
$$;
alter table public.payment_charge_attempts drop constraint payment_charge_attempts_amount_cents_check;
alter table public.payment_charge_attempts add constraint payment_charge_attempts_amount_cents_check check (
    amount_cents > 0 and amount_cents <= 200000);
alter table public.appointment_settlements drop constraint appointment_settlements_amount_check;
alter table public.appointment_settlements add constraint appointment_settlements_amount_check check (
    amount_cents >= 0 and amount_cents <= 200000);
alter table public.appointment_settlements drop constraint appointment_settlements_quoted_amount_check;
alter table public.appointment_settlements add constraint appointment_settlements_quoted_amount_check check (
    quoted_amount_cents is null or (quoted_amount_cents >= 0 and quoted_amount_cents <= 200000));
alter table public.appointment_settlements drop constraint appointment_settlements_adjustment_evidence;
alter table public.appointment_settlements add constraint appointment_settlements_adjustment_evidence check (
    (reference_fee_cents is null and fee_adjustment_reason is null)
    or (reference_fee_cents is not null and reference_fee_cents between 1 and 200000 and quoted_amount_cents is not null
        and (quoted_amount_cents <> reference_fee_cents or supersedes_id is not null)
        and fee_adjustment_reason is not null and length(btrim(fee_adjustment_reason)) between 1 and 200));
alter table public.visit_bills drop constraint visit_bills_total_check;
alter table public.visit_bills add constraint visit_bills_total_check check (
    total_cents between 0 and 200000);
alter table public.visit_bills drop constraint visit_bills_reference_check;
alter table public.visit_bills add constraint visit_bills_reference_check check (
    (reference_fee_cents is null and fee_adjustment_reason is null)
    or (reference_fee_cents between 1 and 200000 and char_length(btrim(coalesce(fee_adjustment_reason, ''))) between 1 and 200));
alter table public.visit_external_payments drop constraint visit_external_payments_amount_check;
alter table public.visit_external_payments add constraint visit_external_payments_amount_check check (
    amount_cents between 1 and 200000);
alter table public.payment_refunds drop constraint payment_refunds_amount_check;
alter table public.payment_refunds add constraint payment_refunds_amount_check check (
    amount_cents between 1 and 200000);
alter table public.payment_refund_reviews drop constraint payment_refund_reviews_amount_check;
alter table public.payment_refund_reviews add constraint payment_refund_reviews_amount_check check (
    amount_cents between 1 and 200000);
alter table public.sale_tax_lines drop constraint sale_tax_lines_taxable_cents_check;
alter table public.sale_tax_lines add constraint sale_tax_lines_taxable_cents_check check (
    taxable_cents between 0 and 200000);
drop function if exists public.correct_visit_payment(uuid, uuid, uuid, text, integer, text, uuid);
create or replace function public.appointment_settlements_visit_bill_guard() returns trigger
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
begin
  perform pg_advisory_xact_lock(public.appointment_settlement_lock_key(new.appointment_id));
  if exists (select 1 from public.visit_bills b where b.studio_id = new.studio_id and b.appointment_id = new.appointment_id) then
    raise exception 'visit_is_billed: this visit is paid through split payments, so a single payment outcome cannot be recorded for it' using errcode = 'PY004';
  end if;
  return new;
end;
$$;

create or replace function public.visit_external_payments_guard() returns trigger
language plpgsql volatile set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    new.recorded_at := now();
    if new.state = 'confirmed' then new.confirmed_at := now(); end if;
    if new.state = 'voided' then
      raise exception 'visit_external_payments: a payment is never created voided' using errcode = '23514';
    end if;
    -- Defence in depth: the payment must sit on a live bill of the same studio, visit and currency.
    if not exists (select 1 from public.visit_bills b where b.id = new.bill_id and b.studio_id = new.studio_id and b.appointment_id = new.appointment_id
                      and b.currency = new.currency and b.superseded_at is null) then
      raise exception 'visit_external_payments: the payment does not match the live bill (studio, visit or currency)' using errcode = '23514';
    end if;
    return new;
  end if;
  if tg_op = 'DELETE' then
    raise exception 'visit_external_payments: financial history is never deleted' using errcode = '23514';
  end if;
  if new.id is distinct from old.id or new.studio_id is distinct from old.studio_id or new.appointment_id is distinct from old.appointment_id
     or new.bill_id is distinct from old.bill_id or new.method is distinct from old.method
     or new.amount_cents is distinct from old.amount_cents or new.currency is distinct from old.currency
     or new.submission_id is distinct from old.submission_id or new.recorded_by_practitioner_id is distinct from old.recorded_by_practitioner_id
     or new.recorded_at is distinct from old.recorded_at or new.note is distinct from old.note then
    raise exception 'visit_external_payments: a payment is never edited' using errcode = '23514';
  end if;
  -- The only moves: pending -> confirmed, pending -> voided. A confirmed payment is final (money returned is a refund).
  if old.state is distinct from new.state then
    if not (old.state = 'pending_confirmation' and new.state in ('confirmed', 'voided')) then
      raise exception 'visit_external_payments: % -> % is not allowed', old.state, new.state using errcode = '23514';
    end if;
    if new.state = 'confirmed' then new.confirmed_at := now(); end if;
    if new.state = 'voided' then new.voided_at := now(); end if;
  elsif new.confirmed_at is distinct from old.confirmed_at or new.confirmed_by_practitioner_id is distinct from old.confirmed_by_practitioner_id
        or new.voided_at is distinct from old.voided_at or new.voided_by_practitioner_id is distinct from old.voided_by_practitioner_id
        or new.void_reason is distinct from old.void_reason then
    raise exception 'visit_external_payments: confirmation and void evidence is written once, with the state move' using errcode = '23514';
  end if;
  return new;
end;
$$;

create or replace function public.visit_bill_reduction_tax(p_bill uuid, p_new_total integer)
returns integer
language plpgsql stable security definer set search_path = pg_catalog, pg_temp
as $$
declare
  o public.visit_bills%rowtype;
  s public.visit_bills%rowtype;
  v_taken bigint;
  v_reduced bigint;
  v_covered bigint;
  v_step bigint;
begin
  select * into o from public.visit_bills b where b.id = p_bill;
  if not found or o.tax_settings_id is null then
    return null;
  end if;
  select * into s from public.visit_bills b where b.studio_id = o.studio_id and b.appointment_id = o.appointment_id and b.supersedes_id is null;
  if not found or s.tax_settings_id is null then
    raise exception 'visit_bills: the bill''s first version carries no tax' using errcode = '23514';
  end if;
  select coalesce(sum(r.reversed_tax_cents), 0) into v_taken
    from public.payment_refunds r
   where r.studio_id = o.studio_id and r.appointment_id = o.appointment_id and r.kind = 'price_reduction'
     and r.status <> 'failed' and r.reversed_tax_cents is not null;
  if p_new_total >= o.total_cents then
    return s.tax_cents - v_taken;
  end if;
  v_reduced := least(greatest(s.total_cents - p_new_total, 0), s.total_cents);
  v_covered := case when s.total_cents = 0 then 0 else (2 * v_reduced * s.tax_cents + s.total_cents) / (2 * s.total_cents::bigint) end;
  v_step := greatest(0, least(v_covered - v_taken, s.tax_cents - v_taken, o.total_cents - p_new_total));
  return (s.tax_cents - v_taken - v_step)::integer;
end;
$$;

alter table public.visit_external_payments drop constraint visit_external_payments_cash_check;
alter table public.visit_external_payments add constraint visit_external_payments_cash_check check (method <> 'paid_cash' or state = 'confirmed');
alter table public.visit_external_payments drop constraint visit_external_payments_state_evidence_check;
alter table public.visit_external_payments add constraint visit_external_payments_state_evidence_check check (
    (state = 'pending_confirmation' and confirmed_at is null and confirmed_by_practitioner_id is null
      and voided_at is null and voided_by_practitioner_id is null and void_reason is null)
    or (state = 'confirmed' and confirmed_at is not null and confirmed_by_practitioner_id is not null
      and voided_at is null and voided_by_practitioner_id is null and void_reason is null)
    or (state = 'voided' and confirmed_at is null and confirmed_by_practitioner_id is null
      and voided_at is not null and voided_by_practitioner_id is not null and char_length(btrim(coalesce(void_reason, ''))) between 1 and 500));
drop index if exists public.visit_external_payments_one_correction;
alter table public.visit_external_payments drop constraint if exists visit_external_payments_corrects_fk;
alter table public.visit_external_payments drop column if exists corrects_payment_id;

create or replace function public.payment_refund_sale_tax(p_attempt uuid, p_external uuid)
returns table (sale_kind text, sale_id uuid, tax_cents integer)
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select case when s.id is not null then 'bill' else 'attempt' end, coalesce(s.id, a.id), coalesce(s.tax_cents, a.tax_cents)
    from public.payment_charge_attempts a
    left join public.visit_bills b on b.id = a.visit_bill_id
    left join public.visit_bills s on s.studio_id = b.studio_id and s.appointment_id = b.appointment_id and s.supersedes_id is null
   where p_attempt is not null and a.id = p_attempt
  union all
  select 'bill', s.id, s.tax_cents
    from public.visit_external_payments e
    join public.visit_bills b on b.id = e.bill_id
    join public.visit_bills s on s.studio_id = b.studio_id and s.appointment_id = b.appointment_id and s.supersedes_id is null
   where p_attempt is null and e.id = p_external;
$$;

create or replace function public.list_client_payment_receipts(p_studio_id uuid, p_client_id uuid)
returns table (source text, payment_id uuid, method text, amount_cents integer, currency text, paid_at timestamptz, livemode boolean)
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  with visits as (
    select ap.id from public.appointments ap where ap.studio_id = p_studio_id and ap.client_id = p_client_id
  )
  select * from (
    select 'charge_attempt'::text, a.id, 'card'::text, a.amount_cents, a.currency, a.charged_at, a.stripe_livemode
    from public.payment_charge_attempts a
    where a.studio_id = p_studio_id and a.client_id = p_client_id and a.status = 'succeeded'
      and nullif(a.stripe_payment_intent_id, '') is not null and a.charged_at is not null
    union all
    select 'visit_external_payment', e.id, e.method, e.amount_cents, e.currency, coalesce(e.confirmed_at, e.recorded_at), null::boolean
    from public.visit_external_payments e
    where e.studio_id = p_studio_id and e.appointment_id in (select id from visits) and e.state = 'confirmed' and e.voided_at is null
    union all
    select 'settlement', t.id, t.method, case when t.method = 'waived' then 0 else t.amount_cents end, t.currency, t.recorded_at, null::boolean
    from public.appointment_settlements t
    where t.studio_id = p_studio_id and t.appointment_id in (select id from visits) and t.superseded_at is null
      and (t.method = 'waived' or (t.method in ('paid_cash', 'paid_e_transfer', 'paid_other_external') and t.amount_cents > 0))
  ) rows (source, payment_id, method, amount_cents, currency, paid_at, livemode)
  order by paid_at desc, payment_id desc
  limit 500;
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
drop trigger preserve_settlement_fee_adjustment on public.appointment_settlements;
create trigger preserve_settlement_fee_adjustment before insert or update of reference_fee_cents, fee_adjustment_reason on public.appointment_settlements
  for each row execute function public.preserve_settlement_fee_adjustment();

drop trigger if exists payment_charge_attempts_shown_balance_trg on public.payment_charge_attempts;
drop function if exists public.payment_charge_attempts_shown_balance();
alter table public.payment_charge_attempts drop constraint if exists payment_charge_attempts_shown_balance_check;
alter table public.payment_charge_attempts drop column if exists shown_balance_cents;
drop function if exists public.record_balance_payment(uuid, uuid, integer, boolean, text, integer, uuid, text);
drop function if exists public.ensure_visit_balance_bill(uuid, uuid, integer, boolean, uuid);
drop function if exists public.visit_takes_bill_payments(uuid, uuid);
drop trigger if exists visit_bills_opening_guard_trg on public.visit_bills;
drop function if exists public.visit_bills_opening_guard();
drop index if exists public.visit_bills_opening_settlement_idx;
alter table public.visit_bills drop constraint if exists visit_bills_opening_settlement_fk;
alter table public.visit_bills drop column if exists opening_settlement_id;
alter table public.appointment_settlements drop column if exists received_at;
commit;
