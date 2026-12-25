-- ORDER: apply this BEFORE the application change ships
-- 0622 (payments, Sam, 24 Dec 2026): take the rest of a visit that was recorded as part paid.
--
-- A visit paid short has one recorded outcome (appointment_settlements), and until now nothing more could be collected on
-- it. This gives the BALANCE its own bill (visit_bills), so the later payments are ordinary bill payments: cash, a transfer
-- that waits for confirmation, or a card. The first payment's record is never edited, replaced or copied.
--
--   visit_bills.opening_settlement_id        the recorded part payment this bill is the balance of. Null on every other bill.
--   ensure_visit_balance_bill(...)           owner only. Makes that bill once, or returns the live one.
--   record_balance_payment(...)              owner only. Checks the balance shown and records a cash or transfer payment, as one step.
--   payment_charge_attempts.shown_balance_cents   the balance the owner's screen showed when this card payment was prepared.
--   visit_takes_bill_payments(...)           internal. Split payments are on for the studio, or this visit's bill is a balance.
--
-- MONEY.
--   * bill total = the fee quoted with the recorded payment, plus the tax recorded with it, less what was collected. What the
--     visit cost is therefore the recorded payment plus the bill, and what is owed is what the bill still owes.
--   * tax comes only from the lines recorded with the first payment (sale_tax_lines), never from today's tax settings. Recorded
--     tax with no lines cannot be split, so no bill is made. The two parts add up to the tax on the whole fee.
--   * a corrected record keeps the fee of the record it corrects, not today's price (preserve_settlement_fee_adjustment, 0446).
--     Records corrected before this may hold a later price: a visit whose records disagree on its fee gets no bill (recorded_fee_changed).
--   * the owner's screen sends the balance it showed. A different balance is refused (balance_changed), for the first payment on the
--     balance and for every later one, so a second device with an old balance collects nothing. The check and the payment happen under
--     one hold of the visit's lock: record_balance_payment for cash and transfers, a check on the new row for a card. A repeat of the
--     same submit is let through, so it is answered as already recorded.
--   * more than the balance is refused by the money rule every bill has (visit_payment_refusal), under the visit's own lock.
--   * a visit with card money outside a bill, or a card payment already prepared, gets no balance bill.
--
-- CORRECTIONS (owner only, correct_visit_payment). A mistake in a recorded cash or transfer payment is corrected by a new record
-- that names the old one. Nothing is overwritten or deleted, and a card payment is never corrected here: Stripe holds that record.
--   * the first payment: its record is superseded, as 0187 always did, and the balance bill gets a new version for the new balance.
--   * a later payment: it is voided with who, when and why, and the corrected payment names it (corrects_payment_id).
--   * amount 0 means the payment never happened.
--   * a corrected payment keeps the day the money was received (received_at, confirmed_at), so receipts and years stay right.
--   * refused while a card payment or refund is in progress, when the payment was refunded, or when more than the visit costs
--     would count as paid.
--
-- LIMIT. The $2,000 ceiling came from 0073's first estimate of a card payment, not from Stripe or a bank. It becomes the largest
-- amount Stripe takes in one payment, $999,999.99, everywhere a visit's money is kept. The balance still bounds every payment.
--
-- GATES. The split_payments switch is not read for a balance bill and not changed. Every other visit keeps its behaviour:
-- the functions replaced for it below differ from their current versions only where this bill is named.
begin;
set local lock_timeout = '5s';

alter table public.appointment_settlements add column received_at timestamptz;
comment on column public.appointment_settlements.received_at is
  '0622. When the money was received, on a payment recorded again to correct it; recorded_at is when the correction was made. Null on every other record. Never edited.';

alter table public.visit_bills add column opening_settlement_id uuid;
alter table public.visit_bills add constraint visit_bills_opening_settlement_fk
  foreign key (opening_settlement_id) references public.appointment_settlements (id) on delete restrict;
create index visit_bills_opening_settlement_idx on public.visit_bills (opening_settlement_id) where opening_settlement_id is not null;
comment on column public.visit_bills.opening_settlement_id is
  '0622. The recorded part payment this bill is the balance of; null on every other bill. Each later version of the bill carries it. Never edited.';

-- The first version is checked against the recorded payment. Later versions inherit the link from the version they replace, so
-- visit_bill_supersede (0461) needs no change; a correction of the first payment moves it to the corrected record.
create function public.visit_bills_opening_guard() returns trigger
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare
  v_before uuid;
begin
  if tg_op = 'UPDATE' then
    if new.opening_settlement_id is distinct from old.opening_settlement_id then
      raise exception 'visit_bills: the recorded payment behind a balance is never changed' using errcode = '23514';
    end if;
    return new;
  end if;
  if new.supersedes_id is not null then
    select b.opening_settlement_id into v_before from public.visit_bills b where b.id = new.supersedes_id;
    if new.opening_settlement_id is null then
      new.opening_settlement_id := v_before;
    elsif new.opening_settlement_id is distinct from v_before and not exists (
      select 1 from public.appointment_settlements t
       where t.id = new.opening_settlement_id and t.supersedes_id = v_before and t.superseded_at is null and t.currency = new.currency) then
      raise exception 'visit_bills: a balance follows its first payment, or the correction of it' using errcode = '23514';
    end if;
    return new;
  end if;
  if new.opening_settlement_id is not null and not exists (
    select 1 from public.appointment_settlements t
     where t.id = new.opening_settlement_id and t.studio_id = new.studio_id and t.appointment_id = new.appointment_id
       and t.superseded_at is null and t.currency = new.currency
       and t.method in ('paid_cash', 'paid_e_transfer', 'paid_other_external')) then
    raise exception 'visit_bills: a balance belongs to the live recorded payment of the same visit' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all privileges on function public.visit_bills_opening_guard() from public, anon, authenticated, service_role;
create trigger visit_bills_opening_guard_trg before insert or update on public.visit_bills
  for each row execute function public.visit_bills_opening_guard();

create function public.visit_takes_bill_payments(p_studio_id uuid, p_appointment_id uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select public.platform_rollout_enabled_for('split_payments', p_studio_id)
      or exists (select 1 from public.visit_bills b
                  where b.studio_id = p_studio_id and b.appointment_id = p_appointment_id
                    and b.superseded_at is null and b.opening_settlement_id is not null);
$$;
revoke all privileges on function public.visit_takes_bill_payments(uuid, uuid) from public, anon, authenticated, service_role;
comment on function public.visit_takes_bill_payments(uuid, uuid) is '0622. Whether this visit takes bill payments: split payments are on, or its bill is the balance of a part payment. Internal.';

create function public.ensure_visit_balance_bill(
  p_studio_id uuid, p_appointment_id uuid, p_expected_cents integer, p_livemode boolean, p_submission_id uuid default null
) returns table (result text, bill_id uuid, total_cents integer, currency text)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare
  actor uuid;
  v_status text;
  v_live public.visit_bills%rowtype;
  t public.appointment_settlements%rowtype;
  v_lines integer;
  v_fee_tax integer;
  v_tax integer;
  v_subtotal integer;
  v_total integer;
  v_left integer;
  v_new uuid;
begin
  actor := public.session_actor_practitioner(p_studio_id);
  if not public.is_studio_owner(p_studio_id) then
    return query select 'not_owner'::text, null::uuid, null::integer, null::text; return;
  end if;
  if p_appointment_id is null or p_expected_cents is null or p_expected_cents not between 1 and 99999999 then
    return query select 'invalid_input'::text, null::uuid, null::integer, null::text; return;
  end if;
  perform 1 from public.appointments a where a.id = p_appointment_id and a.studio_id = p_studio_id;
  if not found then
    return query select 'not_found'::text, null::uuid, null::integer, null::text; return;
  end if;
  perform pg_advisory_xact_lock(public.appointment_settlement_lock_key(p_appointment_id));
  select * into v_live from public.visit_bills b
   where b.studio_id = p_studio_id and b.appointment_id = p_appointment_id and b.superseded_at is null;
  if found then
    if v_live.opening_settlement_id is not null
       and not exists (select 1 from public.visit_external_payments e where e.studio_id = p_studio_id and e.submission_id = p_submission_id)
       and not exists (select 1 from public.payment_charge_attempts a where a.studio_id = p_studio_id and a.submission_id = p_submission_id) then
      select p.outstanding_cents into v_left from public.visit_payment_position(p_studio_id, p_appointment_id) p;
      if v_left is distinct from p_expected_cents then
        return query select 'balance_changed'::text, v_live.id, v_left, v_live.currency; return;
      end if;
    end if;
    return query select 'exists'::text, v_live.id, v_live.total_cents, v_live.currency; return;
  end if;
  select a.status into v_status from public.appointments a where a.id = p_appointment_id and a.studio_id = p_studio_id for share;
  if v_status is distinct from 'completed' then
    return query select 'not_completed'::text, null::uuid, null::integer, null::text; return;
  end if;
  select * into t from public.appointment_settlements s
   where s.studio_id = p_studio_id and s.appointment_id = p_appointment_id and s.superseded_at is null for share;
  if not found or t.method not in ('paid_cash', 'paid_e_transfer', 'paid_other_external') or t.quoted_amount_cents is null
     or coalesce(t.subtotal_cents, t.amount_cents) >= t.quoted_amount_cents then
    return query select 'no_part_payment'::text, null::uuid, null::integer, null::text; return;
  end if;
  if t.reference_fee_cents is null and exists (
    with recursive earlier as (
      select s.* from public.appointment_settlements s where s.id = t.supersedes_id
      union all
      select s.* from public.appointment_settlements s join earlier e on s.id = e.supersedes_id
    )
    select 1 from earlier e
     where e.quoted_amount_cents <> t.quoted_amount_cents
        or (e.method = 'still_owes' and coalesce(e.subtotal_cents, e.amount_cents) <> t.quoted_amount_cents)
  ) then
    return query select 'recorded_fee_changed'::text, null::uuid, null::integer, null::text; return;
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
  if exists (select 1 from public.studio_payment_jurisdictions j where j.studio_id = p_studio_id and j.payment_currency <> t.currency) then
    return query select 'currency_changed'::text, null::uuid, null::integer, null::text; return;
  end if;

  -- The tax on the whole recorded fee, from the recorded rates, less the tax the first payment already carried.
  select count(*), coalesce(sum(round(t.quoted_amount_cents::numeric * l.rate_milli_pct / 100000)), 0)::integer into v_lines, v_fee_tax
    from public.sale_tax_lines l where l.studio_id = p_studio_id and l.sale_kind = 'settlement' and l.sale_id = t.id;
  if v_lines = 0 and coalesce(t.tax_cents, 0) > 0 then
    return query select 'tax_unavailable'::text, null::uuid, null::integer, null::text; return;
  end if;
  v_tax := v_fee_tax - coalesce(t.tax_cents, 0);
  v_subtotal := t.quoted_amount_cents - coalesce(t.subtotal_cents, t.amount_cents);
  v_total := v_subtotal + v_tax;
  if v_tax < 0 or v_total not between 1 and 99999999 then
    return query select 'tax_unavailable'::text, null::uuid, null::integer, null::text; return;
  end if;
  if v_total is distinct from p_expected_cents then
    return query select 'balance_changed'::text, null::uuid, v_total, t.currency; return;
  end if;

  insert into public.visit_bills as b (studio_id, appointment_id, currency, total_cents, created_by_practitioner_id, opening_settlement_id,
                                       tax_settings_id, tax_date, subtotal_cents, tax_cents)
  values (p_studio_id, p_appointment_id, t.currency, v_total, actor, t.id, t.tax_settings_id, t.tax_date,
          case when t.tax_settings_id is not null then v_subtotal end, case when t.tax_settings_id is not null then v_tax end)
  returning b.id into v_new;
  insert into public.sale_tax_lines (studio_id, sale_kind, sale_id, service_id, studio_tax_id, label, rate_milli_pct, pricing_mode, tax_date, taxable_cents, tax_cents)
  select p_studio_id, 'visit_bill', v_new, l.service_id, l.studio_tax_id, l.label, l.rate_milli_pct, l.pricing_mode, l.tax_date, v_subtotal,
         round(t.quoted_amount_cents::numeric * l.rate_milli_pct / 100000)::integer - l.tax_cents
    from public.sale_tax_lines l where l.studio_id = p_studio_id and l.sale_kind = 'settlement' and l.sale_id = t.id;
  return query select 'created'::text, v_new, v_total, t.currency;
end;
$$;
revoke all privileges on function public.ensure_visit_balance_bill(uuid, uuid, integer, boolean, uuid) from public, anon, service_role;
grant execute on function public.ensure_visit_balance_bill(uuid, uuid, integer, boolean, uuid) to authenticated;
comment on function public.ensure_visit_balance_bill(uuid, uuid, integer, boolean, uuid) is
  '0622. Owner-only. Makes the one bill for the balance of a visit recorded as part paid; idempotent. The recorded payment is not changed.';

-- 0446, and a correction keeps the fee first recorded for the visit.
create or replace function public.preserve_settlement_fee_adjustment() returns trigger
language plpgsql set search_path = pg_catalog, pg_temp as $$
declare
  previous public.appointment_settlements%rowtype;
  v_amount integer;
begin
  if tg_op = 'UPDATE' then
    if new.reference_fee_cents is distinct from old.reference_fee_cents
       or new.fee_adjustment_reason is distinct from old.fee_adjustment_reason
       or new.received_at is distinct from old.received_at then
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
      -- Zero is only ever a payment that never happened (correct_visit_payment).
      if v_amount < 0
         or (v_amount = 0 and not (new.method like 'paid\_%' and new.supersedes_id::text = coalesce(current_setting('hone.payment_correction', true), '')))
         or (new.method <> 'waived' and v_amount > new.quoted_amount_cents)
         or (new.method = 'still_owes' and v_amount <> new.quoted_amount_cents)
         or (new.method = 'waived' and v_amount <> coalesce(nullif(new.quoted_amount_cents, 0), previous.reference_fee_cents)) then
        raise exception 'settlement_adjusted_amount_invalid' using errcode = 'check_violation';
      end if;
    else
      new.quoted_amount_cents := coalesce(previous.quoted_amount_cents, new.quoted_amount_cents);
    end if;
  end if;
  if tg_op = 'INSERT' and new.received_at is not null
     and (new.supersedes_id is null or new.supersedes_id::text is distinct from nullif(current_setting('hone.payment_correction', true), '')) then
    raise exception 'appointment_settlements: received_at is written only by a correction' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
drop trigger preserve_settlement_fee_adjustment on public.appointment_settlements;
create trigger preserve_settlement_fee_adjustment before insert or update of reference_fee_cents, fee_adjustment_reason, received_at on public.appointment_settlements
  for each row execute function public.preserve_settlement_fee_adjustment();

-- 0394, with the gate also open for a balance bill.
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
  if not public.visit_takes_bill_payments(p_studio_id, p_appointment_id) then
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

-- 0461, with the gate also open for a balance bill.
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
  if not public.visit_takes_bill_payments(p_studio_id, p_appointment_id) then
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

-- 0187, except that a card may be charged against the balance's own bill.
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
       -- 0622. A visit whose balance has its own bill takes card payments against that bill.
       and not exists (
         select 1 from public.visit_bills b
          where b.studio_id = p_studio_id and b.appointment_id = p_appointment_id
            and b.superseded_at is null and b.opening_settlement_id = t.id
       )
  );
$$;

-- 0501, with the earlier payment named beside a balance bill's total.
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
    select true, t.appointment_id, t.method, t.amount_cents, t.currency, coalesce(t.received_at, t.recorded_at),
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
    'bill', case when v_bill_id is not null then jsonb_build_object('id', v_bill_id, 'total_cents', v_bill_total)
      || coalesce((select jsonb_build_object('earlier_paid_cents', o.amount_cents) from public.visit_bills vb
                   join public.appointment_settlements o on o.id = vb.opening_settlement_id where vb.id = v_bill_id), '{}'::jsonb) end,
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

-- ---------------------------------------------------------------------------
-- The limit
-- ---------------------------------------------------------------------------
alter table public.payment_charge_attempts drop constraint payment_charge_attempts_amount_cents_check;
alter table public.payment_charge_attempts add constraint payment_charge_attempts_amount_cents_check check (
    amount_cents > 0 and amount_cents <= 99999999);
alter table public.appointment_settlements drop constraint appointment_settlements_amount_check;
alter table public.appointment_settlements add constraint appointment_settlements_amount_check check (
    amount_cents >= 0 and amount_cents <= 99999999);
alter table public.appointment_settlements drop constraint appointment_settlements_quoted_amount_check;
alter table public.appointment_settlements add constraint appointment_settlements_quoted_amount_check check (
    quoted_amount_cents is null or (quoted_amount_cents >= 0 and quoted_amount_cents <= 99999999));
alter table public.appointment_settlements drop constraint appointment_settlements_adjustment_evidence;
alter table public.appointment_settlements add constraint appointment_settlements_adjustment_evidence check (
    (reference_fee_cents is null and fee_adjustment_reason is null)
    or (reference_fee_cents is not null and reference_fee_cents between 1 and 99999999 and quoted_amount_cents is not null
        and (quoted_amount_cents <> reference_fee_cents or supersedes_id is not null)
        and fee_adjustment_reason is not null and length(btrim(fee_adjustment_reason)) between 1 and 200));
alter table public.visit_bills drop constraint visit_bills_total_check;
alter table public.visit_bills add constraint visit_bills_total_check check (
    total_cents between 0 and 99999999);
alter table public.visit_bills drop constraint visit_bills_reference_check;
alter table public.visit_bills add constraint visit_bills_reference_check check (
    (reference_fee_cents is null and fee_adjustment_reason is null)
    or (reference_fee_cents between 1 and 99999999 and char_length(btrim(coalesce(fee_adjustment_reason, ''))) between 1 and 200));
alter table public.visit_external_payments drop constraint visit_external_payments_amount_check;
alter table public.visit_external_payments add constraint visit_external_payments_amount_check check (
    amount_cents between 1 and 99999999);
alter table public.payment_refunds drop constraint payment_refunds_amount_check;
alter table public.payment_refunds add constraint payment_refunds_amount_check check (
    amount_cents between 1 and 99999999);
alter table public.payment_refund_reviews drop constraint payment_refund_reviews_amount_check;
alter table public.payment_refund_reviews add constraint payment_refund_reviews_amount_check check (
    amount_cents between 1 and 99999999);
alter table public.sale_tax_lines drop constraint sale_tax_lines_taxable_cents_check;
alter table public.sale_tax_lines add constraint sale_tax_lines_taxable_cents_check check (
    taxable_cents between 0 and 99999999);
-- Each command keeps its body; only the ceiling in it changes.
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
    if position('200000' in pg_get_functiondef(f.oid)) = 0 then
      raise exception '0622: % does not hold the limit this changes', f.proname using errcode = '55000';
    end if;
    execute replace(pg_get_functiondef(f.oid), '200000', '99999999');
    v_done := v_done + 1;
  end loop;
  if v_done <> cardinality(v_names) then
    raise exception '0622: expected % functions with the limit, found %', cardinality(v_names), v_done using errcode = '55000';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Corrections
-- ---------------------------------------------------------------------------
alter table public.visit_external_payments add column corrects_payment_id uuid;
alter table public.visit_external_payments add constraint visit_external_payments_corrects_fk
  foreign key (corrects_payment_id, studio_id) references public.visit_external_payments (id, studio_id) on delete restrict;
create unique index visit_external_payments_one_correction on public.visit_external_payments (corrects_payment_id) where corrects_payment_id is not null;
comment on column public.visit_external_payments.corrects_payment_id is
  '0622. The recorded payment this one corrects. The corrected payment stays, voided, with who, when and why.';
alter table public.visit_external_payments drop constraint visit_external_payments_cash_check;
alter table public.visit_external_payments add constraint visit_external_payments_cash_check check (method <> 'paid_cash' or state in ('confirmed', 'voided'));
alter table public.visit_external_payments drop constraint visit_external_payments_state_evidence_check;
alter table public.visit_external_payments add constraint visit_external_payments_state_evidence_check check (
    (state = 'pending_confirmation' and confirmed_at is null and confirmed_by_practitioner_id is null
      and voided_at is null and voided_by_practitioner_id is null and void_reason is null)
    or (state = 'confirmed' and confirmed_at is not null and confirmed_by_practitioner_id is not null
      and voided_at is null and voided_by_practitioner_id is null and void_reason is null)
    or (state = 'voided' and (confirmed_at is null) = (confirmed_by_practitioner_id is null)
      and voided_at is not null and voided_by_practitioner_id is not null and char_length(btrim(coalesce(void_reason, ''))) between 1 and 500));

-- 0394, open to a correction of the first payment made by correct_visit_payment in the same transaction.
create or replace function public.appointment_settlements_visit_bill_guard() returns trigger
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
begin
  perform pg_advisory_xact_lock(public.appointment_settlement_lock_key(new.appointment_id));
  if exists (select 1 from public.visit_bills b where b.studio_id = new.studio_id and b.appointment_id = new.appointment_id)
     and (new.supersedes_id is null or new.supersedes_id::text is distinct from nullif(current_setting('hone.payment_correction', true), '')) then
    raise exception 'visit_is_billed: this visit is paid through split payments, so a single payment outcome cannot be recorded for it' using errcode = 'PY004';
  end if;
  return new;
end;
$$;

-- 0393, and a received payment may be voided by correct_visit_payment in the same transaction, keeping when it was confirmed.
create or replace function public.visit_external_payments_guard() returns trigger
language plpgsql volatile set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    new.recorded_at := now();
    -- A corrected payment keeps the moment the money was received.
    if new.state = 'confirmed' then
      new.confirmed_at := coalesce((select x.confirmed_at from public.visit_external_payments x
                                     where x.id = new.corrects_payment_id and x.studio_id = new.studio_id and x.appointment_id = new.appointment_id), now());
    end if;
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
     or new.recorded_at is distinct from old.recorded_at or new.note is distinct from old.note
     or new.corrects_payment_id is distinct from old.corrects_payment_id then
    raise exception 'visit_external_payments: a payment is never edited' using errcode = '23514';
  end if;
  -- The only moves: pending -> confirmed, pending -> voided. A confirmed payment is final (money returned is a refund).
  if old.state is distinct from new.state then
    if not (old.state = 'pending_confirmation' and new.state in ('confirmed', 'voided'))
       and not (old.state = 'confirmed' and new.state = 'voided' and new.confirmed_at = old.confirmed_at
                and new.confirmed_by_practitioner_id = old.confirmed_by_practitioner_id
                and coalesce(current_setting('hone.payment_correction', true), '') = old.id::text) then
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

-- 0461, reading the first version of a balance as its first payment was corrected.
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
  -- 0622. A corrected first payment moved the balance: the first version is read as if that payment had been recorded right.
  if s.opening_settlement_id is distinct from o.opening_settlement_id then
    select s.total_cents + was.amount_cents - now_.amount_cents, s.tax_cents + coalesce(was.tax_cents, 0) - coalesce(now_.tax_cents, 0)
      into s.total_cents, s.tax_cents
      from public.appointment_settlements was, public.appointment_settlements now_
     where was.id = s.opening_settlement_id and now_.id = o.opening_settlement_id;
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

-- 0461, with the same reading for the most tax that refunds of the visit can reverse.
create or replace function public.payment_refund_sale_tax(p_attempt uuid, p_external uuid)
returns table (sale_kind text, sale_id uuid, tax_cents integer)
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  with billed as (
    -- 0622. A corrected first payment moved the balance's tax: the first version is read as if that payment had been recorded right.
    select b.id as bill, s.id as sale,
           s.tax_cents + coalesce((select coalesce(was.tax_cents, 0) - coalesce(now_.tax_cents, 0)
                                     from public.visit_bills live
                                     join public.appointment_settlements was on was.id = s.opening_settlement_id
                                     join public.appointment_settlements now_ on now_.id = live.opening_settlement_id
                                    where live.studio_id = b.studio_id and live.appointment_id = b.appointment_id and live.superseded_at is null), 0) as tax
      from public.visit_bills b
      join public.visit_bills s on s.studio_id = b.studio_id and s.appointment_id = b.appointment_id and s.supersedes_id is null
  )
  select case when s.sale is not null then 'bill' else 'attempt' end, coalesce(s.sale, a.id), coalesce(s.tax, a.tax_cents)
    from public.payment_charge_attempts a
    left join billed s on s.bill = a.visit_bill_id
   where p_attempt is not null and a.id = p_attempt
  union all
  select 'bill', s.sale, s.tax
    from public.visit_external_payments e
    join billed s on s.bill = e.bill_id
   where p_attempt is null and e.id = p_external;
$$;

-- 0501, dating a corrected first payment by the day the money was received.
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
    select 'settlement', t.id, t.method, case when t.method = 'waived' then 0 else t.amount_cents end, t.currency, coalesce(t.received_at, t.recorded_at), null::boolean
    from public.appointment_settlements t
    where t.studio_id = p_studio_id and t.appointment_id in (select id from visits) and t.superseded_at is null
      and (t.method = 'waived' or (t.method in ('paid_cash', 'paid_e_transfer', 'paid_other_external') and t.amount_cents > 0))
  ) rows (source, payment_id, method, amount_cents, currency, paid_at, livemode)
  order by paid_at desc, payment_id desc
  limit 500;
$$;

-- The owner corrects a recorded cash or transfer payment: its amount, how it was paid, or that it never happened (0).
create function public.correct_visit_payment(
  p_studio_id uuid, p_appointment_id uuid, p_payment_id uuid, p_method text, p_amount_cents integer, p_reason text, p_submission_id uuid
) returns table (result text, payment_id uuid, source text)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare
  actor uuid;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  e public.visit_external_payments%rowtype;
  n public.visit_external_payments%rowtype;
  t public.appointment_settlements%rowtype;
  b public.visit_bills%rowtype;
  v_later boolean;
  v_billed boolean;
  v_was integer;
  v_room integer;
  v_fee integer;
  v_new uuid := gen_random_uuid();
  v_new_bill uuid := gen_random_uuid();
  v_lines integer;
  v_sub integer;
  v_tax integer;
  v_step integer;
  v_total integer;
  v_bill_tax integer;
begin
  actor := public.session_actor_practitioner(p_studio_id);
  if not public.is_studio_owner(p_studio_id) then
    return query select 'not_owner'::text, null::uuid, null::text; return;
  end if;
  if p_appointment_id is null or p_payment_id is null or p_submission_id is null
     or p_method is null or p_method not in ('paid_cash', 'paid_e_transfer', 'paid_other_external')
     or p_amount_cents is null or p_amount_cents not between 0 and 99999999
     or v_reason is null or length(v_reason) > 500 then
    return query select 'invalid_input'::text, null::uuid, null::text; return;
  end if;
  if p_method = 'paid_e_transfer' and exists (select 1 from public.studio_payment_jurisdictions j where j.studio_id = p_studio_id and j.payment_country = 'US') then
    return query select 'method_unavailable'::text, null::uuid, null::text; return;
  end if;
  perform pg_advisory_xact_lock(public.appointment_settlement_lock_key(p_appointment_id));

  -- A repeated submit answers with the first correction and writes nothing.
  select * into n from public.visit_external_payments x where x.studio_id = p_studio_id and x.submission_id = p_submission_id;
  if found then
    if n.corrects_payment_id = p_payment_id and n.method = p_method and n.amount_cents = p_amount_cents then
      return query select 'already_corrected'::text, n.id, 'visit_external_payment'::text; return;
    end if;
    return query select 'submission_reused'::text, null::uuid, null::text; return;
  end if;
  select * into e from public.visit_external_payments x
   where x.id = p_payment_id and x.studio_id = p_studio_id and x.appointment_id = p_appointment_id for update;
  v_later := found;
  if v_later then
    if e.state = 'pending_confirmation' then
      return query select 'transfer_pending'::text, null::uuid, null::text; return;
    elsif e.state = 'voided' then
      if p_amount_cents = 0 and e.confirmed_at is not null and e.void_reason = v_reason
         and not exists (select 1 from public.visit_external_payments x where x.corrects_payment_id = e.id) then
        return query select 'already_corrected'::text, e.id, 'visit_external_payment'::text; return;
      end if;
      return query select 'payment_changed'::text, null::uuid, null::text; return;
    end if;
    v_was := e.amount_cents;
  else
    select * into t from public.appointment_settlements s
     where s.id = p_payment_id and s.studio_id = p_studio_id and s.appointment_id = p_appointment_id for update;
    if not found then
      if exists (select 1 from public.payment_charge_attempts a where a.id = p_payment_id and a.studio_id = p_studio_id) then
        return query select 'card_payment_not_corrected'::text, null::uuid, null::text; return;
      end if;
      return query select 'not_found'::text, null::uuid, null::text; return;
    end if;
    if t.superseded_at is not null then
      if exists (select 1 from public.appointment_settlements s where s.id = t.superseded_by_settlement_id and s.method = p_method
                    and s.amount_cents = p_amount_cents and s.supersede_reason = v_reason) then
        return query select 'already_corrected'::text, t.superseded_by_settlement_id, 'settlement'::text; return;
      end if;
      return query select 'payment_changed'::text, null::uuid, null::text; return;
    end if;
    if t.method not in ('paid_cash', 'paid_e_transfer', 'paid_other_external') then
      return query select 'not_a_payment'::text, null::uuid, null::text; return;
    end if;
    v_was := t.amount_cents;
  end if;
  if p_amount_cents = v_was and p_method = (case when v_later then e.method else t.method end) then
    return query select 'nothing_to_correct'::text, null::uuid, null::text; return;
  end if;

  -- Money whose final state is not known yet: nothing moves under it.
  if exists (
    select 1 from public.payment_charge_attempts a left join public.sessions s on s.id = a.session_id and s.studio_id = a.studio_id
     where a.studio_id = p_studio_id and a.charge_reason = 'session_payment' and a.status in ('ready', 'pending_stripe')
       and coalesce(a.appointment_id, s.appointment_id) = p_appointment_id
  ) then
    return query select 'payment_in_progress'::text, null::uuid, null::text; return;
  end if;
  if exists (select 1 from public.payment_refunds r where r.studio_id = p_studio_id and r.appointment_id = p_appointment_id and r.status = 'pending_stripe') then
    return query select 'refund_pending'::text, null::uuid, null::text; return;
  end if;
  if exists (select 1 from public.payment_refund_reviews v where v.studio_id = p_studio_id and v.appointment_id = p_appointment_id and v.resolved_at is null) then
    return query select 'review_open'::text, null::uuid, null::text; return;
  end if;
  if v_later and exists (select 1 from public.payment_refunds r where r.external_payment_id = e.id and r.status <> 'failed') then
    return query select 'payment_refunded'::text, null::uuid, null::text; return;
  end if;

  select * into b from public.visit_bills x
   where x.studio_id = p_studio_id and x.appointment_id = p_appointment_id and x.superseded_at is null for update;
  v_billed := found;
  if v_billed then
    select p.outstanding_cents, p.pending_cents into v_room, v_step from public.visit_payment_position(p_studio_id, p_appointment_id) p;
    if p_amount_cents - v_was > v_room then
      if p_amount_cents - v_was <= v_room + v_step then
        return query select 'reserved_for_pending_transfer'::text, null::uuid, null::text; return;
      end if;
      return query select 'exceeds_visit_total'::text, null::uuid, null::text; return;
    end if;
  end if;

  if v_later then
    perform set_config('hone.payment_correction', e.id::text, true);
    update public.visit_external_payments x set state = 'voided', voided_by_practitioner_id = actor, void_reason = v_reason where x.id = e.id;
    perform set_config('hone.payment_correction', '', true);
    if p_amount_cents = 0 then
      return query select 'corrected'::text, e.id, 'visit_external_payment'::text; return;
    end if;
    insert into public.visit_external_payments (id, studio_id, appointment_id, bill_id, method, amount_cents, currency, state, submission_id,
                                                recorded_by_practitioner_id, confirmed_by_practitioner_id, note, corrects_payment_id)
    values (v_new, p_studio_id, p_appointment_id, b.id, p_method, p_amount_cents, e.currency, 'confirmed', p_submission_id, actor, actor, e.note, e.id);
    return query select 'corrected'::text, v_new, 'visit_external_payment'::text; return;
  end if;

  if v_billed and b.opening_settlement_id is distinct from t.id then
    return query select 'payment_changed'::text, null::uuid, null::text; return;
  end if;
  if not v_billed and public.appointment_has_live_card_money(p_studio_id, p_appointment_id, true) then
    return query select 'card_payment_exists'::text, null::uuid, null::text; return;
  end if;
  if exists (select 1 from public.studio_payment_jurisdictions j where j.studio_id = p_studio_id and j.payment_currency <> t.currency) then
    return query select 'currency_changed'::text, null::uuid, null::text; return;
  end if;

  -- The corrected amount is split with the rates recorded with the first payment, never today's.
  v_sub := p_amount_cents;
  v_tax := 0;
  select count(*), coalesce(sum(round(t.quoted_amount_cents::numeric * l.rate_milli_pct / 100000)), 0)::integer into v_lines, v_fee
    from public.sale_tax_lines l where l.studio_id = p_studio_id and l.sale_kind = 'settlement' and l.sale_id = t.id;
  if v_lines = 0 and coalesce(t.tax_cents, 0) > 0 then
    return query select 'tax_unavailable'::text, null::uuid, null::text; return;
  end if;
  v_fee := t.quoted_amount_cents + v_fee;
  if not v_billed and v_fee is not null and p_amount_cents > greatest(v_fee, v_was) then
    return query select 'exceeds_visit_total'::text, null::uuid, null::text; return;
  end if;
  if v_lines > 0 then
    select floor(p_amount_cents::numeric * 100000 / (100000 + sum(l.rate_milli_pct)))::integer + 2 into v_sub
      from public.sale_tax_lines l where l.studio_id = p_studio_id and l.sale_kind = 'settlement' and l.sale_id = t.id;
    v_sub := least(v_sub, p_amount_cents);
    loop
      select coalesce(sum(round(v_sub::numeric * l.rate_milli_pct / 100000)), 0)::integer into v_step
        from public.sale_tax_lines l where l.studio_id = p_studio_id and l.sale_kind = 'settlement' and l.sale_id = t.id;
      exit when v_sub = 0 or v_sub + v_step <= p_amount_cents;
      v_sub := v_sub - 1;
    end loop;
    v_tax := p_amount_cents - v_sub;
  end if;
  if v_billed then
    v_total := b.total_cents + v_was - p_amount_cents;
    v_bill_tax := b.tax_cents + coalesce(t.tax_cents, 0) - v_tax;
    -- Splitting one tax over two amounts can round a cent past what the balance holds: that cent moves to the first payment.
    v_step := case when v_bill_tax < 0 then v_bill_tax when v_bill_tax > v_total then v_bill_tax - v_total else 0 end;
    if v_step <> 0 and abs(v_step) <= v_lines and v_tax + v_step between 0 and p_amount_cents then
      v_tax := v_tax + v_step;
      v_sub := v_sub - v_step;
      v_bill_tax := v_bill_tax - v_step;
    end if;
    if v_total not between 0 and 99999999 or v_bill_tax < 0 or v_bill_tax > v_total then
      return query select 'tax_unavailable'::text, null::uuid, null::text; return;
    end if;
  end if;

  perform set_config('hone.payment_correction', t.id::text, true);
  update public.appointment_settlements s set superseded_at = now(), superseded_by_settlement_id = v_new where s.id = t.id;
  insert into public.appointment_settlements (id, studio_id, appointment_id, method, amount_cents, quoted_amount_cents, recorded_by_practitioner_id, note,
                                              supersedes_id, supersede_reason, received_at, tax_settings_id, tax_date, subtotal_cents, tax_cents)
  values (v_new, p_studio_id, p_appointment_id, p_method, p_amount_cents, t.quoted_amount_cents, actor, t.note, t.id, v_reason,
          case when v_was > 0 then coalesce(t.received_at, t.recorded_at) end, t.tax_settings_id, t.tax_date,
          case when t.tax_settings_id is not null then v_sub end, case when t.tax_settings_id is not null then v_tax end);
  perform set_config('hone.payment_correction', '', true);
  -- Any cent the rounding leaves over goes to the first line, so the lines add up to the tax.
  insert into public.sale_tax_lines (studio_id, sale_kind, sale_id, service_id, studio_tax_id, label, rate_milli_pct, pricing_mode, tax_date, taxable_cents, tax_cents)
  select p_studio_id, 'settlement', v_new, l.service_id, l.studio_tax_id, l.label, l.rate_milli_pct, l.pricing_mode, l.tax_date, v_sub,
         round(v_sub::numeric * l.rate_milli_pct / 100000)::integer
           + case when row_number() over (order by l.id) = 1 then v_tax - (sum(round(v_sub::numeric * l.rate_milli_pct / 100000)) over ())::integer else 0 end
    from public.sale_tax_lines l where l.studio_id = p_studio_id and l.sale_kind = 'settlement' and l.sale_id = t.id;
  if v_billed then
    update public.visit_bills x set superseded_at = now(), superseded_by_id = v_new_bill where x.id = b.id;
    insert into public.visit_bills (id, studio_id, appointment_id, currency, total_cents, reference_fee_cents, fee_adjustment_reason, created_by_practitioner_id,
                                    supersedes_id, supersede_reason, tax_settings_id, tax_date, subtotal_cents, tax_cents, opening_settlement_id)
    values (v_new_bill, p_studio_id, p_appointment_id, b.currency, v_total, b.reference_fee_cents, b.fee_adjustment_reason, actor,
            b.id, v_reason, b.tax_settings_id, b.tax_date, case when b.tax_settings_id is not null then v_total - v_bill_tax end, v_bill_tax, v_new);
    insert into public.sale_tax_lines (studio_id, sale_kind, sale_id, service_id, studio_tax_id, label, rate_milli_pct, pricing_mode, tax_date, taxable_cents, tax_cents)
    select p_studio_id, 'visit_bill', v_new_bill, l.service_id, l.studio_tax_id, l.label, l.rate_milli_pct, l.pricing_mode, l.tax_date, v_total - v_bill_tax,
           l.tax_cents + was.tax_cents - now_.tax_cents
      from public.sale_tax_lines l
      join public.sale_tax_lines was on was.sale_kind = 'settlement' and was.sale_id = t.id and was.studio_tax_id = l.studio_tax_id
      join public.sale_tax_lines now_ on now_.sale_kind = 'settlement' and now_.sale_id = v_new and now_.studio_tax_id = l.studio_tax_id
     where l.studio_id = p_studio_id and l.sale_kind = 'visit_bill' and l.sale_id = b.id and b.tax_settings_id is not null;
  end if;
  return query select 'corrected'::text, v_new, 'settlement'::text;
end;
$$;
revoke all privileges on function public.correct_visit_payment(uuid, uuid, uuid, text, integer, text, uuid) from public, anon, service_role;
grant execute on function public.correct_visit_payment(uuid, uuid, uuid, text, integer, text, uuid) to authenticated;
comment on function public.correct_visit_payment(uuid, uuid, uuid, text, integer, text, uuid) is
  '0622. Owner-only. Corrects a recorded cash or transfer payment of a visit with a new record; the old one stays with who, when and why.';

-- One transaction: the visit's lock, taken by the balance check, is still held when the payment is written.
create function public.record_balance_payment(
  p_studio_id uuid, p_appointment_id uuid, p_expected_cents integer, p_livemode boolean, p_method text, p_amount_cents integer,
  p_submission_id uuid, p_note text
) returns table (result text, payment_id uuid, state text)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare
  v_check text;
begin
  select b.result into v_check
    from public.ensure_visit_balance_bill(p_studio_id, p_appointment_id, p_expected_cents, p_livemode, p_submission_id) b;
  if v_check is distinct from 'created' and v_check is distinct from 'exists' then
    return query select coalesce(v_check, 'invalid_input'), null::uuid, null::text; return;
  end if;
  return query select r.result, r.payment_id, r.state
    from public.record_visit_external_payment(p_studio_id, p_appointment_id, p_method, p_amount_cents, p_submission_id, p_note) r;
end;
$$;
revoke all privileges on function public.record_balance_payment(uuid, uuid, integer, boolean, text, integer, uuid, text) from public, anon, service_role;
grant execute on function public.record_balance_payment(uuid, uuid, integer, boolean, text, integer, uuid, text) to authenticated;
comment on function public.record_balance_payment(uuid, uuid, integer, boolean, text, integer, uuid, text) is
  '0622. Owner-only. Records a cash or transfer payment on a visit''s balance only while the balance is the one the screen showed.';

alter table public.payment_charge_attempts add column shown_balance_cents integer;
alter table public.payment_charge_attempts add constraint payment_charge_attempts_shown_balance_check check (
    shown_balance_cents is null or shown_balance_cents between 1 and 99999999);
comment on column public.payment_charge_attempts.shown_balance_cents is
  '0622. The balance the owner''s screen showed when this card payment was prepared on a balance bill; null on every other attempt.';

-- Fires before payment_charge_attempts_visit_bill_guard_trg (name order) and takes the same lock.
create function public.payment_charge_attempts_shown_balance() returns trigger
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare
  v_left integer;
begin
  perform pg_advisory_xact_lock(public.appointment_settlement_lock_key(new.appointment_id));
  -- A repeat of the same submit is answered by the unique submission_id, not as a changed balance.
  if exists (select 1 from public.payment_charge_attempts a where a.studio_id = new.studio_id and a.submission_id = new.submission_id) then
    return new;
  end if;
  select p.outstanding_cents into v_left from public.visit_payment_position(new.studio_id, new.appointment_id) p;
  if v_left is distinct from new.shown_balance_cents then
    raise exception 'balance_changed: the balance of the visit is not the one shown' using errcode = 'PY005';
  end if;
  return new;
end;
$$;
revoke all privileges on function public.payment_charge_attempts_shown_balance() from public, anon, authenticated, service_role;
create trigger payment_charge_attempts_shown_balance_trg before insert on public.payment_charge_attempts
  for each row when (new.shown_balance_cents is not null and new.appointment_id is not null)
  execute function public.payment_charge_attempts_shown_balance();


do $$
begin
  if has_function_privilege('anon', 'public.correct_visit_payment(uuid,uuid,uuid,text,integer,text,uuid)', 'execute')
     or has_function_privilege('service_role', 'public.correct_visit_payment(uuid,uuid,uuid,text,integer,text,uuid)', 'execute')
     or has_function_privilege('anon', 'public.record_balance_payment(uuid,uuid,integer,boolean,text,integer,uuid,text)', 'execute')
     or has_function_privilege('service_role', 'public.record_balance_payment(uuid,uuid,integer,boolean,text,integer,uuid,text)', 'execute')
     or has_function_privilege('authenticated', 'public.payment_charge_attempts_shown_balance()', 'execute')
     or has_function_privilege('anon', 'public.ensure_visit_balance_bill(uuid,uuid,integer,boolean,uuid)', 'execute')
     or has_function_privilege('service_role', 'public.ensure_visit_balance_bill(uuid,uuid,integer,boolean,uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.visit_takes_bill_payments(uuid,uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.payment_receipt_snapshot(uuid,text,uuid)', 'execute')
     or has_function_privilege('anon', 'public.record_visit_external_payment(uuid,uuid,text,integer,uuid,text)', 'execute')
     or has_function_privilege('anon', 'public.request_payment_refund(uuid,uuid,uuid,uuid,integer,text,text,uuid)', 'execute') then
    raise exception '0622: a command is executable by a role it was not granted to' using errcode = '55000';
  end if;
end;
$$;

commit;
