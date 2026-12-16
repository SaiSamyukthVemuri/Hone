-- Rollback of 0446_sale_tax.sql. Refuses once any sale carries tax: dropping the lines would lose the record of tax
-- charged. Restores the 0394 (including visit_bill_supersede and request_payment_refund), 0254, 0381, 0187 and 0442 bodies it replaced, with their grants.
begin;
set local lock_timeout = '5s';

lock table public.sale_tax_lines in access exclusive mode;

do $$
begin
  if exists (select 1 from public.sale_tax_lines)
     or exists (select 1 from public.visit_bills where tax_settings_id is not null)
     or exists (select 1 from public.appointment_settlements where tax_settings_id is not null) then
    raise exception '0446 rollback: a sale already carries tax' using errcode = 'check_violation';
  end if;
end;
$$;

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
  -- A card payment already PREPARED the old way (a 'ready' attempt, no bill) could still be charged on top of split tenders, so the visit is refused a
  -- bill until that attempt is finished or cancelled.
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
  insert into public.visit_bills as b (studio_id, appointment_id, currency, total_cents, reference_fee_cents, fee_adjustment_reason, created_by_practitioner_id)
  values (p_studio_id, p_appointment_id, v_ccy, v_total, case when v_total is distinct from v_quote then v_quote end, v_reason, actor)
  returning b.id into v_new;
  return query select 'created'::text, v_new, v_total, v_ccy;
end;
$$;

create or replace function public.record_appointment_settlement(
  p_studio_id           uuid,
  p_appointment_id      uuid,
  p_method              text,
  p_amount_cents        integer,
  p_note                text,
  p_livemode            boolean
)
returns table (result text, settlement_id uuid, recorded_at timestamptz)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_practitioner uuid;
  v_note         text := nullif(btrim(coalesce(p_note, '')), '');
  v_status       text;
  v_quoted       integer;
  v_id           uuid;
  v_at           timestamptz;
begin
  if p_studio_id is null or p_appointment_id is null then
    return query select 'invalid_input'::text, null::uuid, null::timestamptz;
    return;
  end if;

  -- The closed vocabulary MINUS waived. Stated positively so a future value
  -- added to the CHECK does not silently become practitioner-recordable.
  if p_method is null or p_method not in (
       'paid_cash', 'paid_e_transfer', 'paid_other_external', 'still_owes'
     ) then
    if p_method = 'waived' then
      return query select 'owner_only'::text, null::uuid, null::timestamptz;
      return;
    end if;
    return query select 'invalid_input'::text, null::uuid, null::timestamptz;
    return;
  end if;

  if p_amount_cents is null
     or p_amount_cents < 0
     or p_amount_cents > 200000
     or (v_note is not null and length(v_note) > 500) then
    return query select 'invalid_input'::text, null::uuid, null::timestamptz;
    return;
  end if;

  -- THE TRUST BOUNDARY. Raises for a non-member / inactive caller with a
  -- mapped safe message, exactly as every other 0167/0181 command does.
  v_practitioner := public.session_actor_practitioner(p_studio_id);

  -- HON-44 (Sam decision 12): recording what a client paid is a financial act and
  -- is OWNER-ONLY. Decided before the appointment is looked at, so a
  -- non-owner learns nothing about it. Same closed code the waived path uses.
  if not public.is_studio_owner(p_studio_id) then
    return query select 'owner_only'::text, null::uuid, null::timestamptz;
    return;
  end if;

  -- The appointment is scoped by BOTH id and studio, so a forged or borrowed
  -- id from another tenant is NOT FOUND rather than FORBIDDEN: the caller
  -- learns nothing about whether it exists elsewhere.
  select a.status into v_status
    from public.appointments a
   where a.id = p_appointment_id
     and a.studio_id = p_studio_id;
  if not found then
    return query select 'not_found'::text, null::uuid, null::timestamptz;
    return;
  end if;

  -- A disposition is a fact about a visit that HAPPENED. Recording one against
  -- a cancelled or no-show appointment would put revenue against a visit the
  -- calendar says did not occur; those have their own fee reasons in the
  -- charge ledger.
  if v_status is distinct from 'completed' then
    return query select 'not_completed'::text, null::uuid, null::timestamptz;
    return;
  end if;

  -- SERIALIZE THE DECISION BEFORE LOOKING AT IT. Taken AFTER authority is
  -- proven, so an unauthenticated or cross-tenant caller can never make the
  -- database take a lock on its behalf. Released automatically at commit.
  perform pg_advisory_xact_lock(public.appointment_settlement_lock_key(p_appointment_id));

  -- ---------------------------------------------------------------------
  -- SIDE-EFFECT ORDERING. EVERY REFUSAL IS DECIDED BEFORE ANYTHING IS WRITTEN.
  --
  -- The first draft retired the prepared card attempt and only then asked
  -- whether the settlement could be recorded. A refusal below is a plain
  -- `return query` — a NORMAL RETURN, which COMMITS — so a practitioner could
  -- be told `card_payment_exists` or `already_settled` while her prepared
  -- charge had already been silently cancelled. Reachable in ordinary use:
  -- payment_charge_attempts_active_session_payment_uniq is scoped to
  -- (session_id, stripe_livemode), so one appointment can legitimately carry a
  -- ready attempt on one session and a pending_stripe or succeeded attempt on
  -- another, or across two modes.
  --
  -- So retirement is now the LAST thing before the insert, and every refusal
  -- happens above it. A refused settlement mutates ZERO payment-charge rows.
  -- If the insert itself raises, the transaction rolls back and the retirement
  -- goes with it.
  -- ---------------------------------------------------------------------
  -- 1. IS THIS VISIT ALREADY SETTLED? Asked directly rather than inferred from
  --    a unique-index conflict after the fact, because by then the retirement
  --    would already have happened.
  select t.id, t.recorded_at into v_id, v_at
    from public.appointment_settlements t
   where t.studio_id = p_studio_id
     and t.appointment_id = p_appointment_id
     and t.superseded_at is null
   limit 1;
  if v_id is not null then
    return query select 'already_settled'::text, v_id, v_at;
    return;
  end if;

  -- 2. CARD MONEY THAT CANNOT BE RETIRED. pending_stripe is in flight;
  --    succeeded-and-retained is money Hone holds; a ready row carrying
  --    execution evidence is not safely "merely prepared".
  if public.appointment_has_live_card_money(p_studio_id, p_appointment_id, coalesce(p_livemode, true)) then
    return query select 'card_payment_exists'::text, null::uuid, null::timestamptz;
    return;
  end if;

  -- 3. THE SERVICE-VALUE SNAPSHOT, derived ONCE into a local. Called a second
  --    time it could return a different number than the one validated, because
  --    pricing is ordinary mutable data.
  v_quoted := public.appointment_quoted_amount_cents(p_studio_id, p_appointment_id);
  if v_quoted is not null and (v_quoted < 0 or v_quoted > 200000) then
    -- A RESOLVED price outside this column's domain. NOT clamped, because
    -- 200000 would be a fabricated service value in the number FIN-01A divides
    -- by; NOT nulled, because NULL means "could not be resolved" and this price
    -- resolved perfectly well. A closed refusal instead, so the table CHECK is
    -- never the control flow and no raw database error reaches a practitioner.
    return query select 'invalid_input'::text, null::uuid, null::timestamptz;
    return;
  end if;

  -- 4. ONLY NOW. Choosing a non-card outcome is the decision not to use the
  --    prepared charge, and by this point the settlement WILL be written.
  perform public.retire_ready_card_attempts(
    p_studio_id, p_appointment_id, v_practitioner);

  insert into public.appointment_settlements (
    studio_id, appointment_id, method, amount_cents,
    quoted_amount_cents, recorded_by_practitioner_id, note
  )
  values (
    p_studio_id, p_appointment_id, p_method, p_amount_cents,
    -- The value validated above, not a second call: pricing is mutable, and a
    -- re-derivation could store a number that was never checked.
    v_quoted,
    v_practitioner, v_note
  )
  on conflict (studio_id, appointment_id) where superseded_at is null
  do nothing
  returning id, appointment_settlements.recorded_at into v_id, v_at;

  if v_id is not null then
    return query select 'recorded'::text, v_id, v_at;
    return;
  end if;

  -- The insert conflicted, so a live settlement already exists. REPLAY AND
  -- DOUBLE-SUBMIT LAND HERE: the caller gets the SAME business result and the
  -- id of the record that actually holds the truth, never a second row and
  -- never a raised unique violation.
  select t.id, t.recorded_at into v_id, v_at
    from public.appointment_settlements t
   where t.studio_id = p_studio_id
     and t.appointment_id = p_appointment_id
     and t.superseded_at is null
   limit 1;

  return query select 'already_settled'::text, v_id, v_at;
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
     or (p_method <> 'waived' and p_amount_cents > p_final_fee_cents)
     or (p_method = 'still_owes' and p_amount_cents <> p_final_fee_cents)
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
  -- Locking the appointment after the advisory lock also closes a concurrent
  -- status correction while this checkout is being committed.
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

  -- The established settlement currency trigger derives the studio currency.
  -- Retirement happens after every refusal and rolls back if the insert fails.
  perform public.retire_ready_card_attempts(p_studio_id, p_appointment_id, actor);
  return query
    insert into public.appointment_settlements as s (
      studio_id, appointment_id, method, amount_cents, quoted_amount_cents,
      recorded_by_practitioner_id, note, reference_fee_cents, fee_adjustment_reason
    ) values (
      p_studio_id, p_appointment_id, p_method, p_amount_cents, p_final_fee_cents,
      actor, internal_note, baseline, reason
    ) returning 'recorded'::text, s.id, s.recorded_at;
end;
$$;

create or replace function public.supersede_appointment_settlement(
  p_studio_id              uuid,
  p_expected_settlement_id uuid,
  p_method                 text,
  p_amount_cents           integer,
  p_reason                 text,
  p_note                   text,
  p_livemode               boolean
)
returns table (
  result text,
  settlement_id uuid,
  superseded_settlement_id uuid,
  recorded_at timestamptz
)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_practitioner   uuid;
  v_reason         text := nullif(btrim(coalesce(p_reason, '')), '');
  v_note           text := nullif(btrim(coalesce(p_note, '')), '');
  v_old            public.appointment_settlements%rowtype;
  v_appointment_id uuid;
  v_quoted         integer;
  v_id             uuid;
  v_at             timestamptz;
begin
  if p_studio_id is null or p_expected_settlement_id is null then
    return query select 'invalid_input'::text, null::uuid, null::uuid, null::timestamptz;
    return;
  end if;

  -- The full vocabulary is available to a correction, waived included: the
  -- command is already owner-gated, which is the authority a waiver requires.
  if p_method is null or p_method not in (
       'paid_cash', 'paid_e_transfer', 'paid_other_external', 'waived', 'still_owes'
     ) then
    return query select 'invalid_input'::text, null::uuid, null::uuid, null::timestamptz;
    return;
  end if;

  -- A CORRECTION MUST SAY WHY. Enforced here as well as by CHECK so the caller
  -- gets a closed result code instead of a constraint violation.
  if v_reason is null
     or length(v_reason) > 500
     or p_amount_cents is null
     or p_amount_cents < 0
     or p_amount_cents > 200000
     or (v_note is not null and length(v_note) > 500) then
    return query select 'invalid_input'::text, null::uuid, null::uuid, null::timestamptz;
    return;
  end if;

  v_practitioner := public.session_actor_practitioner(p_studio_id);

  if not public.is_studio_owner(p_studio_id) then
    return query select 'not_owner'::text, null::uuid, null::uuid, null::timestamptz;
    return;
  end if;

  -- Scoped by BOTH id and studio: a cross-studio settlement id is NOT FOUND.
  -- Read WITHOUT a row lock first, purely to learn the appointment the lock
  -- key is derived from. Advisory first, row second — the global ordering.
  select t.appointment_id into v_appointment_id
    from public.appointment_settlements t
   where t.id = p_expected_settlement_id
     and t.studio_id = p_studio_id;
  if not found then
    return query select 'not_found'::text, null::uuid, null::uuid, null::timestamptz;
    return;
  end if;

  perform pg_advisory_xact_lock(public.appointment_settlement_lock_key(v_appointment_id));

  select * into v_old
    from public.appointment_settlements t
   where t.id = p_expected_settlement_id
     and t.studio_id = p_studio_id
   for update;
  if not found then
    return query select 'not_found'::text, null::uuid, null::uuid, null::timestamptz;
    return;
  end if;

  -- Somebody else corrected this record between the owner opening the screen
  -- and submitting. Report it; do not silently correct a different record.
  if v_old.superseded_at is not null then
    return query select 'stale_target'::text, null::uuid, v_old.id, null::timestamptz;
    return;
  end if;

  -- A correction cannot conjure external money for a visit Hone was actually
  -- paid for. Refund the card charge first if the card fact is the wrong one;
  -- the card fact is never mutated from here.
  -- SAME ORDERING LAW. stale_target above, then card money, then the snapshot,
  -- and only then retirement — so a refused correction mutates zero
  -- payment-charge rows and leaves the settlement history untouched.
  if p_method <> 'still_owes'
     and public.appointment_has_live_card_money(p_studio_id, v_old.appointment_id, coalesce(p_livemode, true)) then
    return query select 'card_payment_exists'::text, null::uuid, v_old.id, null::timestamptz;
    return;
  end if;

  v_quoted := public.appointment_quoted_amount_cents(p_studio_id, v_old.appointment_id);
  if v_quoted is not null and (v_quoted < 0 or v_quoted > 200000) then
    return query select 'invalid_input'::text, null::uuid, v_old.id, null::timestamptz;
    return;
  end if;

  perform public.retire_ready_card_attempts(
    p_studio_id, v_old.appointment_id, v_practitioner);

  -- RETIRE FIRST, THEN INSERT. The single-truth partial unique index counts
  -- LIVE rows and is checked immediately, so inserting the replacement while
  -- the original is still live raises a duplicate-key error every time. The
  -- successor id is therefore minted up front, the original is retired
  -- pointing AT it, and the replacement is inserted with that id — legal only
  -- because appointment_settlements_superseded_by_fk is deferred to commit.
  v_id := gen_random_uuid();

  update public.appointment_settlements t
     set superseded_at = now(),
         superseded_by_settlement_id = v_id
   where t.id = v_old.id
     and t.superseded_at is null;

  insert into public.appointment_settlements (
    id, studio_id, appointment_id, method, amount_cents,
    quoted_amount_cents, recorded_by_practitioner_id, note,
    supersedes_id, supersede_reason
  )
  values (
    v_id, p_studio_id, v_old.appointment_id, p_method, p_amount_cents,
    v_quoted,
    v_practitioner, v_note,
    v_old.id, v_reason
  )
  returning appointment_settlements.recorded_at into v_at;

  return query select 'corrected'::text, v_id, v_old.id, v_at;
end;
$$;

-- 0394's bodies.
create or replace function public.visit_bill_supersede(p_studio uuid, p_appointment uuid, p_new_total integer, p_reason text, p_actor uuid)
returns uuid
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare
  o public.visit_bills%rowtype;
  v_new uuid := gen_random_uuid();
begin
  select * into o from public.visit_bills b where b.studio_id = p_studio and b.appointment_id = p_appointment and b.superseded_at is null for update;
  if not found then raise exception 'visit_bills: no live bill to supersede' using errcode = '23514'; end if;
  update public.visit_bills set superseded_at = now(), superseded_by_id = v_new where id = o.id;
  insert into public.visit_bills (id, studio_id, appointment_id, currency, total_cents, reference_fee_cents, fee_adjustment_reason,
                                  created_by_practitioner_id, supersedes_id, supersede_reason)
  values (v_new, o.studio_id, o.appointment_id, o.currency, p_new_total, o.reference_fee_cents, o.fee_adjustment_reason,
          p_actor, o.id, p_reason);
  return v_new;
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
  end if;
  v_status := case when p_attempt_id is not null then 'pending_stripe' else 'succeeded' end;
  insert into public.payment_refunds as r (studio_id, appointment_id, attempt_id, external_payment_id, amount_cents, currency, kind, reason, status,
                                           reduced_bill_id, submission_id, requested_by_practitioner_id, confirmed_by_practitioner_id)
  values (p_studio_id, p_appointment_id, p_attempt_id, p_external_payment_id, p_amount_cents, v_ccy, p_kind, v_reason, v_status,
          v_new_bill, p_submission_id, actor, case when p_external_payment_id is not null then actor end)
  returning r.id into v_id;
  return query select 'requested'::text, v_id, v_status, v_new_bill;
end;
$$;

create or replace function public.preserve_settlement_fee_adjustment() returns trigger
language plpgsql set search_path = pg_catalog, pg_temp as $$
declare
  previous public.appointment_settlements%rowtype;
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
        -- An explicit owner correction reverses the zero-fee waiver. Keep the
        -- original waiver in the history and restore the actual booking quote.
        new.quoted_amount_cents := previous.reference_fee_cents;
      else
        new.quoted_amount_cents := previous.quoted_amount_cents;
      end if;
      if new.amount_cents <= 0
         or (new.method <> 'waived' and new.amount_cents > new.quoted_amount_cents)
         or (new.method = 'still_owes' and new.amount_cents <> new.quoted_amount_cents)
         or (new.method = 'waived' and new.amount_cents <> coalesce(nullif(new.quoted_amount_cents, 0), previous.reference_fee_cents)) then
        raise exception 'settlement_adjusted_amount_invalid' using errcode = 'check_violation';
      end if;
    end if;
  end if;
  return new;
end;
$$;

create or replace function public.withdraw_studio_tax(p_studio_id uuid, p_studio_tax_id uuid)
returns table (result text)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare
  v_tax public.studio_taxes%rowtype;
  v_today date;
begin
  perform public.session_actor_practitioner(p_studio_id);
  if not public.is_studio_owner(p_studio_id) then
    return query select 'not_owner'::text; return;
  end if;
  select * into v_tax from public.studio_taxes t where t.id = p_studio_tax_id and t.studio_id = p_studio_id for update;
  if v_tax.id is null then
    return query select 'not_found'::text; return;
  end if;
  select (now() at time zone s.timezone)::date into v_today from public.studios s where s.id = p_studio_id;
  if v_today is null or v_tax.effective_from < v_today then
    return query select 'started'::text; return;
  end if;
  if exists (select 1 from public.studio_tax_services ts where ts.studio_tax_id = v_tax.id) then
    return query select 'in_use'::text; return;
  end if;
  perform set_config('hone.withdraw_studio_tax', v_tax.id::text, true);
  delete from public.studio_taxes where id = v_tax.id;
  perform set_config('hone.withdraw_studio_tax', '', true);
  return query select 'withdrawn'::text;
end;
$$;

create or replace function public.initialize_studio_payment_jurisdiction_from_history(
  p_studio_id uuid,
  p_payment_country text,
  p_payment_currency text,
  p_actor text,
  p_reason text,
  p_verification_reference text,
  p_acknowledge_configured_prices boolean default false,
  -- F2/F3: the exact test-mode evidence the operator reviewed. NULL = none.
  p_acknowledged_test_account_ids text[] default null,
  p_acknowledged_test_attempt_ids uuid[] default null
)
returns table (
  out_result text,
  out_payment_country text,
  out_payment_currency text
)
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_country text := upper(btrim(coalesce(p_payment_country, '')));
  v_currency text := lower(btrim(coalesce(p_payment_currency, '')));
  v_actor text := btrim(coalesce(p_actor, ''));
  v_reason text := btrim(coalesce(p_reason, ''));
  v_ack_prices boolean := coalesce(p_acknowledge_configured_prices, false);
  v_reference text := btrim(coalesce(p_verification_reference, ''));
  v_given_accounts text[];
  v_given_attempts uuid[];
  v_need_accounts text[];
  v_need_attempts uuid[];
  v_unlisted text[];
  v_row public.studio_payment_jurisdictions%rowtype;
  -- F5: the pinned universe. Extending it is a reviewed migration.
  c_money_universe constant text[] := array[
    'appointment_payments', 'appointment_settlements', 'client_payment_methods',
    'client_pricing', 'client_stripe_customers', 'manual_fee_charge_attempts',
    'payment_charge_attempts', 'payment_recovery_tokens', 'payment_refund_reviews', 'payment_refunds',
    'pending_booking_payment_sessions', 'services', 'sessions',
    'stripe_account_provisioning_attempts', 'stripe_charge_attempts',
    'stripe_customer_provisioning_attempts', 'stripe_disputes', 'stripe_events',
    'stripe_payment_audit', 'stripe_refund_attempts', 'stripe_refunds',
    'studio_payment_settings', 'studios', 'visit_bills',
    'visit_external_payments'
  ];
begin
  if p_studio_id is null
     or not ((v_country = 'CA' and v_currency = 'cad')
             or (v_country = 'US' and v_currency = 'usd'))
     or length(v_actor) not between 1 and 200
     or length(v_reason) not between 1 and 1000
     or array_position(p_acknowledged_test_account_ids, null) is not null
     or array_position(p_acknowledged_test_attempt_ids, null) is not null then
    return query select 'invalid_input'::text, null::text, null::text;
    return;
  end if;

  if length(v_reference) not between 1 and 1000 then
    return query select 'verification_required'::text, null::text, null::text;
    return;
  end if;

  perform 1 from public.studios st where st.id = p_studio_id for no key update;
  if not found then
    return query select 'not_found'::text, null::text, null::text;
    return;
  end if;

  select * into v_row
    from public.studio_payment_jurisdictions j
   where j.studio_id = p_studio_id
   for update;
  if found then
    if v_row.payment_country = v_country and v_row.payment_currency = v_currency then
      return query select 'unchanged'::text, v_row.payment_country, v_row.payment_currency;
    else
      return query select 'refused_already_initialized'::text,
                          v_row.payment_country, v_row.payment_currency;
    end if;
    return;
  end if;

  perform 1 from public.studio_payment_settings s
    where s.studio_id = p_studio_id for share;
  perform 1 from public.studios st where st.id = p_studio_id for update;
  -- F4: a settings row committed between the share lock above and the studio
  -- upgrade is covered from here on.
  perform 1 from public.studio_payment_settings s
    where s.studio_id = p_studio_id for share;

  -- F5: fail closed on any money-shaped table this command does not know.
  select array_agg(c.relname::text order by c.relname)
    into v_unlisted
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public'
     and c.relkind in ('r', 'p')
     and not (c.relname::text = any (c_money_universe))
     and exists (select 1 from pg_catalog.pg_attribute a
                  where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
                    and (a.attname in ('currency', 'stripe_account_id')
                         or a.attname::text like '%\_cents' escape '\'));
  if v_unlisted is not null then
    return query select 'refused_unlisted_money_table'::text, null::text, null::text;
    return;
  end if;

  if exists (select 1 from public.appointment_payments ap
              where ap.studio_id = p_studio_id)
     or exists (select 1 from public.pending_booking_payment_sessions ps
                 where ps.studio_id = p_studio_id) then
    return query select 'refused_unverifiable_history'::text, null::text, null::text;
    return;
  end if;

  -- A null currency is "distinct", so it refuses too.
  if exists (select 1 from public.payment_charge_attempts p
              where p.studio_id = p_studio_id and p.currency is distinct from v_currency)
     or exists (select 1 from public.appointment_settlements t
                 where t.studio_id = p_studio_id and t.currency is distinct from v_currency)
     or exists (select 1 from public.manual_fee_charge_attempts f
                 where f.studio_id = p_studio_id and f.currency is distinct from v_currency)
     or exists (select 1 from public.stripe_charge_attempts sc
                 where sc.studio_id = p_studio_id and sc.currency is distinct from v_currency)
     or exists (select 1 from public.stripe_refunds r
                 where r.studio_id = p_studio_id and r.currency is distinct from v_currency)
     or exists (select 1 from public.stripe_refund_attempts ra
                 where ra.studio_id = p_studio_id and ra.currency is distinct from v_currency)
     or exists (select 1 from public.stripe_disputes d
                 where d.studio_id = p_studio_id and d.currency is distinct from v_currency)
     or exists (select 1 from public.stripe_payment_audit au
                 where au.studio_id = p_studio_id and au.currency is distinct from v_currency)
     -- 0393: the visit payment ledger carries its own currency.
     or exists (select 1 from public.visit_bills vb
                 where vb.studio_id = p_studio_id and vb.currency is distinct from v_currency)
     or exists (select 1 from public.visit_external_payments vp
                 where vp.studio_id = p_studio_id and vp.currency is distinct from v_currency)
     or exists (select 1 from public.payment_refunds pr
                 where pr.studio_id = p_studio_id and pr.currency is distinct from v_currency)
     or exists (select 1 from public.payment_refund_reviews rv
                 where rv.studio_id = p_studio_id and rv.currency is distinct from v_currency) then
    return query select 'refused_currency_history'::text, null::text, null::text;
    return;
  end if;

  -- An observed country is never overridden, in either mode.
  if exists (select 1 from public.studio_payment_settings s
              where s.studio_id = p_studio_id
                and s.stripe_account_id is not null
                and s.stripe_account_country is not null
                and (s.stripe_account_country_conflict is not null
                     or s.stripe_account_country <> v_country)) then
    return query select 'refused_account_mismatch'::text, null::text, null::text;
    return;
  end if;

  -- F6: evidence NO acknowledgement can cure. Live or unknown mode must be
  -- bound and observed; a test-mode row must name a test-mode bound account
  -- (observed as this country, or never observed); only a test-mode
  -- provisioning attempt may name no account at all.
  if exists (select 1 from public.studio_payment_settings s
              where s.studio_id = p_studio_id
                and s.stripe_account_id is not null
                and s.stripe_account_country is null
                and s.stripe_livemode is distinct from false)
     or exists (select 1 from public.studio_named_stripe_accounts(p_studio_id) r
                 where case
                         when r.stripe_livemode is distinct from false then
                           not public.studio_account_acceptable_for_jurisdiction(
                                 p_studio_id, r.stripe_account_id, r.stripe_livemode, v_country, false)
                         when r.stripe_account_id is null then not r.is_attempt
                         else not public.studio_account_acceptable_for_jurisdiction(
                                p_studio_id, r.stripe_account_id, false, v_country, true)
                       end) then
    return query select 'refused_account_unverified'::text, null::text, null::text;
    return;
  end if;

  -- F2/F3: what remains needs acknowledgement, by exact id.
  select coalesce(array_agg(distinct s.stripe_account_id order by s.stripe_account_id), '{}')
    into v_need_accounts
    from public.studio_payment_settings s
   where s.studio_id = p_studio_id and s.stripe_livemode = false
     and s.stripe_account_id is not null and s.stripe_account_country is null;
  select coalesce(array_agg(a.id order by a.id), '{}')
    into v_need_attempts
    from public.stripe_account_provisioning_attempts a
   where a.studio_id = p_studio_id and a.stripe_livemode = false
     and a.stripe_account_id is null;
  select coalesce(array_agg(distinct g order by g), '{}') into v_given_accounts
    from unnest(coalesce(p_acknowledged_test_account_ids, '{}')) g;
  select coalesce(array_agg(distinct g order by g), '{}') into v_given_attempts
    from unnest(coalesce(p_acknowledged_test_attempt_ids, '{}')) g;

  if v_given_accounts is distinct from v_need_accounts
     or v_given_attempts is distinct from v_need_attempts then
    return query select
      case when cardinality(v_given_accounts) = 0 and cardinality(v_given_attempts) = 0
           then 'refused_test_account_unobserved'
           else 'refused_test_acknowledgement_stale' end,
      null::text, null::text;
    return;
  end if;

  if not v_ack_prices and (
       exists (select 1 from public.services sv
                where sv.studio_id = p_studio_id and coalesce(sv.price_cents, 0) > 0)
    or exists (select 1 from public.client_pricing cp
                where cp.studio_id = p_studio_id)
    or exists (select 1 from public.studios st
                where st.id = p_studio_id
                  and (coalesce(st.late_cancel_fee_cents, 0) > 0
                       or coalesce(st.no_show_fee_cents, 0) > 0))
    or exists (select 1 from public.sessions se
                where se.studio_id = p_studio_id and se.price_paid_cents is not null)
  ) then
    return query select 'refused_priced_configuration'::text, null::text, null::text;
    return;
  end if;

  insert into public.studio_payment_jurisdictions
    (studio_id, payment_country, payment_currency, source, verification_reference)
  values (p_studio_id, v_country, v_currency, 'operator', v_reference);

  insert into public.studio_payment_jurisdiction_changes
    (studio_id, from_country, from_currency, to_country, to_currency,
     actor, reason, prices_acknowledged, verification_reference, history_verified,
     unobserved_test_accounts_acknowledged, unbound_test_attempts_acknowledged)
  values
    (p_studio_id, null, null, v_country, v_currency,
     v_actor, v_reason, v_ack_prices, v_reference, true,
     v_need_accounts, v_need_attempts);

  return query select 'initialized'::text, v_country, v_currency;
end;
$$;

create or replace function public.initialize_studio_payment_jurisdiction_from_history_v2(
  p_studio_id uuid,
  p_payment_country text,
  p_payment_currency text,
  p_actor text,
  p_reason text,
  p_verification_reference text,
  p_acknowledge_configured_prices boolean default false,
  -- F2/F3: the exact test-mode evidence the operator reviewed. NULL = none.
  p_acknowledged_test_account_ids text[] default null,
  p_acknowledged_test_attempt_ids uuid[] default null,
  -- 0257: the failed live/unknown-mode attempts that never bound an account.
  p_acknowledged_failed_attempt_ids uuid[] default null,
  p_failed_attempts_evidence text default null
)
returns table (
  out_result text,
  out_payment_country text,
  out_payment_currency text
)
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_country text := upper(btrim(coalesce(p_payment_country, '')));
  v_currency text := lower(btrim(coalesce(p_payment_currency, '')));
  v_actor text := btrim(coalesce(p_actor, ''));
  v_reason text := btrim(coalesce(p_reason, ''));
  v_ack_prices boolean := coalesce(p_acknowledge_configured_prices, false);
  v_reference text := btrim(coalesce(p_verification_reference, ''));
  v_given_accounts text[];
  v_given_attempts uuid[];
  v_need_accounts text[];
  v_need_attempts uuid[];
  v_given_failed uuid[];
  v_need_failed uuid[];
  c_failed_evidence constant text := 'stripe_live_account_census_by_studio_metadata';
  v_unlisted text[];
  v_row public.studio_payment_jurisdictions%rowtype;
  -- F5: the pinned universe. Extending it is a reviewed migration.
  c_money_universe constant text[] := array[
    'appointment_payments', 'appointment_settlements', 'client_payment_methods',
    'client_pricing', 'client_stripe_customers', 'manual_fee_charge_attempts',
    'payment_charge_attempts', 'payment_recovery_tokens', 'payment_refund_reviews', 'payment_refunds',
    'pending_booking_payment_sessions', 'services', 'sessions',
    'stripe_account_provisioning_attempts', 'stripe_charge_attempts',
    'stripe_customer_provisioning_attempts', 'stripe_disputes', 'stripe_events',
    'stripe_payment_audit', 'stripe_refund_attempts', 'stripe_refunds',
    'studio_payment_settings', 'studios', 'visit_bills',
    'visit_external_payments'
  ];
begin
  if p_studio_id is null
     or not ((v_country = 'CA' and v_currency = 'cad')
             or (v_country = 'US' and v_currency = 'usd'))
     or length(v_actor) not between 1 and 200
     or length(v_reason) not between 1 and 1000
     or array_position(p_acknowledged_test_account_ids, null) is not null
     or array_position(p_acknowledged_test_attempt_ids, null) is not null
     or array_position(p_acknowledged_failed_attempt_ids, null) is not null
     or (coalesce(cardinality(p_acknowledged_failed_attempt_ids), 0) > 0
         and p_failed_attempts_evidence is distinct from c_failed_evidence)
     or (coalesce(cardinality(p_acknowledged_failed_attempt_ids), 0) = 0
         and p_failed_attempts_evidence is not null) then
    return query select 'invalid_input'::text, null::text, null::text;
    return;
  end if;

  if length(v_reference) not between 1 and 1000 then
    return query select 'verification_required'::text, null::text, null::text;
    return;
  end if;

  perform 1 from public.studios st where st.id = p_studio_id for no key update;
  if not found then
    return query select 'not_found'::text, null::text, null::text;
    return;
  end if;

  select * into v_row
    from public.studio_payment_jurisdictions j
   where j.studio_id = p_studio_id
   for update;
  if found then
    if v_row.payment_country = v_country and v_row.payment_currency = v_currency then
      return query select 'unchanged'::text, v_row.payment_country, v_row.payment_currency;
    else
      return query select 'refused_already_initialized'::text,
                          v_row.payment_country, v_row.payment_currency;
    end if;
    return;
  end if;

  perform 1 from public.studio_payment_settings s
    where s.studio_id = p_studio_id for share;
  perform 1 from public.studios st where st.id = p_studio_id for update;
  -- F4: a settings row committed between the share lock above and the studio
  -- upgrade is covered from here on.
  perform 1 from public.studio_payment_settings s
    where s.studio_id = p_studio_id for share;

  -- F5: fail closed on any money-shaped table this command does not know.
  select array_agg(c.relname::text order by c.relname)
    into v_unlisted
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public'
     and c.relkind in ('r', 'p')
     and not (c.relname::text = any (c_money_universe))
     and exists (select 1 from pg_catalog.pg_attribute a
                  where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
                    and (a.attname in ('currency', 'stripe_account_id')
                         or a.attname::text like '%\_cents' escape '\'));
  if v_unlisted is not null then
    return query select 'refused_unlisted_money_table'::text, null::text, null::text;
    return;
  end if;

  if exists (select 1 from public.appointment_payments ap
              where ap.studio_id = p_studio_id)
     or exists (select 1 from public.pending_booking_payment_sessions ps
                 where ps.studio_id = p_studio_id) then
    return query select 'refused_unverifiable_history'::text, null::text, null::text;
    return;
  end if;

  -- A null currency is "distinct", so it refuses too.
  if exists (select 1 from public.payment_charge_attempts p
              where p.studio_id = p_studio_id and p.currency is distinct from v_currency)
     or exists (select 1 from public.appointment_settlements t
                 where t.studio_id = p_studio_id and t.currency is distinct from v_currency)
     or exists (select 1 from public.manual_fee_charge_attempts f
                 where f.studio_id = p_studio_id and f.currency is distinct from v_currency)
     or exists (select 1 from public.stripe_charge_attempts sc
                 where sc.studio_id = p_studio_id and sc.currency is distinct from v_currency)
     or exists (select 1 from public.stripe_refunds r
                 where r.studio_id = p_studio_id and r.currency is distinct from v_currency)
     or exists (select 1 from public.stripe_refund_attempts ra
                 where ra.studio_id = p_studio_id and ra.currency is distinct from v_currency)
     or exists (select 1 from public.stripe_disputes d
                 where d.studio_id = p_studio_id and d.currency is distinct from v_currency)
     or exists (select 1 from public.stripe_payment_audit au
                 where au.studio_id = p_studio_id and au.currency is distinct from v_currency)
     -- 0393: the visit payment ledger carries its own currency.
     or exists (select 1 from public.visit_bills vb
                 where vb.studio_id = p_studio_id and vb.currency is distinct from v_currency)
     or exists (select 1 from public.visit_external_payments vp
                 where vp.studio_id = p_studio_id and vp.currency is distinct from v_currency)
     or exists (select 1 from public.payment_refunds pr
                 where pr.studio_id = p_studio_id and pr.currency is distinct from v_currency)
     or exists (select 1 from public.payment_refund_reviews rv
                 where rv.studio_id = p_studio_id and rv.currency is distinct from v_currency) then
    return query select 'refused_currency_history'::text, null::text, null::text;
    return;
  end if;

  -- An observed country is never overridden, in either mode.
  if exists (select 1 from public.studio_payment_settings s
              where s.studio_id = p_studio_id
                and s.stripe_account_id is not null
                and s.stripe_account_country is not null
                and (s.stripe_account_country_conflict is not null
                     or s.stripe_account_country <> v_country)) then
    return query select 'refused_account_mismatch'::text, null::text, null::text;
    return;
  end if;

  -- F6: evidence NO acknowledgement can cure. Live or unknown mode must be
  -- bound and observed; a test-mode row must name a test-mode bound account
  -- (observed as this country, or never observed); only a test-mode
  -- provisioning attempt may name no account at all.
  -- 0257 (the only behavioural change to F6): a live or unknown-mode attempt that
  -- named no account is not a refusal here when it is failed, terminal and
  -- holds no claim token; whether the operator acknowledged exactly those is
  -- decided just below. A pending or processing one still refuses.
  if exists (select 1 from public.studio_payment_settings s
              where s.studio_id = p_studio_id
                and s.stripe_account_id is not null
                and s.stripe_account_country is null
                and s.stripe_livemode is distinct from false)
     or exists (select 1 from public.studio_named_stripe_accounts(p_studio_id) r
                 left join public.stripe_account_provisioning_attempts fa
                   on r.is_attempt and fa.id = r.attempt_id
                 where case
                         when r.stripe_livemode is distinct from false then
                           case
                             when r.is_attempt and r.stripe_account_id is null
                                  and fa.status = 'failed'
                                  and fa.terminal_at is not null
                                  and fa.processing_claim_token is null then false
                             else not public.studio_account_acceptable_for_jurisdiction(
                                    p_studio_id, r.stripe_account_id, r.stripe_livemode, v_country, false)
                           end
                         when r.stripe_account_id is null then not r.is_attempt
                         else not public.studio_account_acceptable_for_jurisdiction(
                                p_studio_id, r.stripe_account_id, false, v_country, true)
                       end) then
    return query select 'refused_account_unverified'::text, null::text, null::text;
    return;
  end if;

  -- 0257: the failed live/unknown-mode attempts that named no account must be
  -- acknowledged by exact id, together with the fixed evidence value.
  select coalesce(array_agg(a.id order by a.id), '{}')
    into v_need_failed
    from public.stripe_account_provisioning_attempts a
   where a.studio_id = p_studio_id and a.stripe_livemode is distinct from false
     and a.stripe_account_id is null
     and a.status = 'failed' and a.terminal_at is not null
     and a.processing_claim_token is null;
  select coalesce(array_agg(distinct g order by g), '{}') into v_given_failed
    from unnest(coalesce(p_acknowledged_failed_attempt_ids, '{}')) g;

  if v_given_failed is distinct from v_need_failed then
    return query select
      case when cardinality(v_given_failed) = 0
           then 'refused_failed_attempt_unacknowledged'
           else 'refused_failed_attempt_acknowledgement_stale' end,
      null::text, null::text;
    return;
  end if;

  -- F2/F3: what remains needs acknowledgement, by exact id.
  select coalesce(array_agg(distinct s.stripe_account_id order by s.stripe_account_id), '{}')
    into v_need_accounts
    from public.studio_payment_settings s
   where s.studio_id = p_studio_id and s.stripe_livemode = false
     and s.stripe_account_id is not null and s.stripe_account_country is null;
  select coalesce(array_agg(a.id order by a.id), '{}')
    into v_need_attempts
    from public.stripe_account_provisioning_attempts a
   where a.studio_id = p_studio_id and a.stripe_livemode = false
     and a.stripe_account_id is null;
  select coalesce(array_agg(distinct g order by g), '{}') into v_given_accounts
    from unnest(coalesce(p_acknowledged_test_account_ids, '{}')) g;
  select coalesce(array_agg(distinct g order by g), '{}') into v_given_attempts
    from unnest(coalesce(p_acknowledged_test_attempt_ids, '{}')) g;

  if v_given_accounts is distinct from v_need_accounts
     or v_given_attempts is distinct from v_need_attempts then
    return query select
      case when cardinality(v_given_accounts) = 0 and cardinality(v_given_attempts) = 0
           then 'refused_test_account_unobserved'
           else 'refused_test_acknowledgement_stale' end,
      null::text, null::text;
    return;
  end if;

  if not v_ack_prices and (
       exists (select 1 from public.services sv
                where sv.studio_id = p_studio_id and coalesce(sv.price_cents, 0) > 0)
    or exists (select 1 from public.client_pricing cp
                where cp.studio_id = p_studio_id)
    or exists (select 1 from public.studios st
                where st.id = p_studio_id
                  and (coalesce(st.late_cancel_fee_cents, 0) > 0
                       or coalesce(st.no_show_fee_cents, 0) > 0))
    or exists (select 1 from public.sessions se
                where se.studio_id = p_studio_id and se.price_paid_cents is not null)
  ) then
    return query select 'refused_priced_configuration'::text, null::text, null::text;
    return;
  end if;

  insert into public.studio_payment_jurisdictions
    (studio_id, payment_country, payment_currency, source, verification_reference)
  values (p_studio_id, v_country, v_currency, 'operator', v_reference);

  insert into public.studio_payment_jurisdiction_changes
    (studio_id, from_country, from_currency, to_country, to_currency,
     actor, reason, prices_acknowledged, verification_reference, history_verified,
     unobserved_test_accounts_acknowledged, unbound_test_attempts_acknowledged,
     failed_attempts_acknowledged, failed_attempts_evidence)
  values
    (p_studio_id, null, null, v_country, v_currency,
     v_actor, v_reason, v_ack_prices, v_reference, true,
     v_need_accounts, v_need_attempts,
     v_need_failed, case when cardinality(v_need_failed) = 0 then null else c_failed_evidence end);

  return query select 'initialized'::text, v_country, v_currency;
end;
$$;

drop table public.sale_tax_lines;
drop function public.sale_tax_lines_guard();
drop function public.studio_sale_tax_from_collected(uuid, uuid, integer);
drop function public.studio_sale_tax(uuid, uuid, integer);
alter table public.payment_charge_attempts drop constraint payment_charge_attempts_fee_untaxed_check;

revoke all privileges on function public.preserve_settlement_fee_adjustment() from public, anon, authenticated, service_role;
revoke all privileges on function public.ensure_visit_bill(uuid, uuid, integer, text, boolean) from public, anon, authenticated, service_role;
revoke all privileges on function public.record_appointment_settlement(uuid, uuid, text, integer, text, boolean) from public, anon, authenticated, service_role;
revoke all privileges on function public.record_adjusted_appointment_settlement(uuid, uuid, text, integer, text, boolean, integer, integer, text)
  from public, anon, authenticated, service_role;
revoke all privileges on function public.supersede_appointment_settlement(uuid, uuid, text, integer, text, text, boolean) from public, anon, authenticated, service_role;
revoke all privileges on function public.withdraw_studio_tax(uuid, uuid) from public, anon, authenticated, service_role;
revoke all privileges on function public.visit_bill_supersede(uuid, uuid, integer, text, uuid) from public, anon, authenticated, service_role;
revoke all privileges on function public.request_payment_refund(uuid, uuid, uuid, uuid, integer, text, text, uuid) from public, anon, authenticated, service_role;
revoke all privileges on function public.initialize_studio_payment_jurisdiction_from_history(uuid, text, text, text, text, text, boolean, text[], uuid[])
  from public, anon, authenticated, service_role;
revoke all privileges on function public.initialize_studio_payment_jurisdiction_from_history_v2(uuid, text, text, text, text, text, boolean, text[], uuid[], uuid[], text)
  from public, anon, authenticated, service_role;
grant execute on function public.initialize_studio_payment_jurisdiction_from_history(uuid, text, text, text, text, text, boolean, text[], uuid[]) to service_role;
grant execute on function public.initialize_studio_payment_jurisdiction_from_history_v2(uuid, text, text, text, text, text, boolean, text[], uuid[], uuid[], text) to service_role;
grant execute on function public.ensure_visit_bill(uuid, uuid, integer, text, boolean) to authenticated;
grant execute on function public.record_appointment_settlement(uuid, uuid, text, integer, text, boolean) to authenticated;
grant execute on function public.record_adjusted_appointment_settlement(uuid, uuid, text, integer, text, boolean, integer, integer, text) to authenticated;
grant execute on function public.supersede_appointment_settlement(uuid, uuid, text, integer, text, text, boolean) to authenticated;
grant execute on function public.withdraw_studio_tax(uuid, uuid) to authenticated;
grant execute on function public.request_payment_refund(uuid, uuid, uuid, uuid, integer, text, text, uuid) to authenticated;

commit;
