-- ===========================================================================
-- 0400: visit payment follow-up — two Codex P2 findings on #1827 (HON-123 / HON-122)
-- ===========================================================================
--
-- 0393 and 0394 are applied and frozen, so both fixes are `create or replace` of the live functions (same signatures, same owners, same ACLs), no table,
-- column, trigger or row is touched, and a visit with no bill behaves exactly as before.
--
--   1. flag_payment_refund_review (0394). Stripe's `created` is whole seconds. A succeeded event followed by a PENDING event of the same refund with the
--      same `created` replaced `succeeded` with `pending` (`>=`), so resolve_payment_refund_review answered `not_settled` until a strictly later event.
--      Now ordered by (event time, status rank); a settled status is never replaced by an unsettled one. Nothing else in the function changes.
--   2. appointment_has_blocking_dependents (0177). It did not count the split-payment records, so the outcome-repair command could revert a PAID, uncharted
--      visit to `confirmed` and hide its payment controls. It now returns the existing class `payment_state` when a live bill, a visit-ledger payment or a
--      card attempt made for a bill exists. revert_appointment_outcome calls it by name and is not redefined.
--
-- ALREADY-STUCK REVIEWS are NOT repaired here (a settled status cannot be inferred from the database): see the read-only reconcile query in the package.
-- ROLLBACK: supabase/rollbacks/0400_visit_payment_followup.down.sql restores the 0394 and 0177 bodies verbatim.
-- ===========================================================================
begin;
set local lock_timeout = '5s';

create or replace function public.flag_payment_refund_review(
  p_attempt_id uuid, p_stripe_refund_id text, p_stripe_refund_status text, p_amount_cents integer, p_currency text,
  p_event_id text, p_event_created bigint, p_reason_code text, p_hone_refund_id text
) returns table (result text, review_id uuid)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare
  a public.payment_charge_attempts%rowtype;
  v_appt uuid;
  v_review public.payment_refund_reviews%rowtype;
  v_hone uuid;
  v_id uuid;
  v_new_rank integer;
  v_old_rank integer;
begin
  if p_attempt_id is null or p_reason_code is null
     or p_reason_code not in ('partial_dashboard_refund', 'unknown_4xx_on_create', 'stuck_pending_24h', 'list_incomplete', 'refund_evidence_refused') then
    return query select 'invalid_input'::text, null::uuid; return;
  end if;
  select x.appointment_id into v_appt from public.payment_charge_attempts x where x.id = p_attempt_id and x.visit_bill_id is not null;
  if not found then
    -- no such attempt, or a legacy visit: the existing application path and its alert are unchanged
    return query select case when exists (select 1 from public.payment_charge_attempts x where x.id = p_attempt_id) then 'not_billed' else 'unknown_payment' end::text, null::uuid;
    return;
  end if;
  if v_appt is null then return query select 'unknown_payment'::text, null::uuid; return; end if;
  perform pg_advisory_xact_lock(public.appointment_settlement_lock_key(v_appt));
  select * into a from public.payment_charge_attempts x where x.id = p_attempt_id for update;
  if p_reason_code in ('list_incomplete', 'refund_evidence_refused') then
    return query select 'billed'::text, null::uuid; return;           -- the caller raises the operator alert; nothing is stored, nothing is frozen
  end if;
  if p_stripe_refund_id is null or p_stripe_refund_id !~ '^re_[A-Za-z0-9]{1,64}$'
     or p_stripe_refund_status is null or p_stripe_refund_status not in ('pending', 'requires_action', 'succeeded', 'failed', 'canceled')
     or p_amount_cents is null or p_amount_cents not between 1 and 200000 or p_currency is null or p_currency not in ('cad', 'usd')
     or p_event_id is null or p_event_id !~ '^evt_[A-Za-z0-9]{1,64}$' or p_event_created is null or p_event_created < 0 then
    return query select 'invalid_input'::text, null::uuid; return;
  end if;
  if a.status <> 'succeeded' or a.currency is distinct from p_currency or p_amount_cents > a.amount_cents then
    return query select 'unknown_payment'::text, null::uuid; return;
  end if;
  select * into v_review from public.payment_refund_reviews v where v.stripe_refund_id = p_stripe_refund_id;
  if found then
    if v_review.attempt_id is distinct from a.id then return query select 'unknown_payment'::text, null::uuid; return; end if;
    -- 0400. ORDER BY (event time, status rank), never by time alone. Stripe's `created` is whole seconds, so two events of ONE refund can tie, and with
    -- `>=` the later-arriving PENDING event replaced a settled one (0394). Now: a settled (succeeded/failed/canceled) status is never replaced by an unsettled one
    -- (whatever the time); a strictly later event wins; at an EQUAL time only a higher rank wins (pending 1 < requires_action 2 < settled 3), so two different
    -- settled statuses at one instant keep the first and leave the review open for support.
    v_new_rank := case p_stripe_refund_status when 'pending' then 1 when 'requires_action' then 2 else 3 end;
    v_old_rank := case v_review.stripe_refund_status when 'pending' then 1 when 'requires_action' then 2 else 3 end;
    if v_review.resolved_at is null
       and not (v_old_rank = 3 and v_new_rank < 3)
       and (p_event_created > v_review.stripe_event_created
            or (p_event_created = v_review.stripe_event_created and v_new_rank > v_old_rank)) then
      update public.payment_refund_reviews
         set stripe_refund_status = p_stripe_refund_status, stripe_event_id = p_event_id, stripe_event_created = p_event_created,
             resolved_at = case when p_stripe_refund_status in ('failed', 'canceled') then now() end,
             closed_code = case p_stripe_refund_status when 'failed' then 'auto_failed' when 'canceled' then 'auto_canceled' end
       where id = v_review.id;
      if p_stripe_refund_status in ('failed', 'canceled') then
        return query select 'auto_closed'::text, v_review.id; return;
      end if;
    end if;
    return query select 'already_flagged'::text, v_review.id; return;
  end if;
  -- 0400. A FAILED or CANCELED event with no review yet (0394 returned 'ignored' and kept nothing) is stored below as an already-closed row when it is a refund made outside Hone, so
  -- an OLDER pending event for the same refund arriving afterwards finds that row and cannot open a review that could never be acknowledged. The three "nothing to review" cases
  -- (the whole payment already back, a refund Hone itself knows) keep returning as before for a terminal event: 'ignored'.
  if a.refund_status = 'succeeded' then
    return query select case when p_stripe_refund_status in ('failed', 'canceled') then 'ignored' else 'covered' end::text, null::uuid; return;
  end if;
  if exists (select 1 from public.payment_refunds r where r.stripe_refund_id = p_stripe_refund_id) or a.stripe_refund_id = p_stripe_refund_id then
    return query select case when p_stripe_refund_status in ('failed', 'canceled') then 'ignored' else 'known' end::text, null::uuid; return;
  end if;
  if p_hone_refund_id is not null and p_hone_refund_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    v_hone := p_hone_refund_id::uuid;
    if exists (select 1 from public.payment_refunds r where r.id = v_hone and r.attempt_id = a.id and r.studio_id = a.studio_id and not r.legacy
                  and r.status = 'pending_stripe' and r.amount_cents = p_amount_cents and r.currency = p_currency) then
      return query select case when p_stripe_refund_status in ('failed', 'canceled') then 'ignored' else 'known' end::text, null::uuid; return;
    end if;
  end if;
  if p_stripe_refund_status in ('failed', 'canceled') then
    -- The 0393 guard opens every review unresolved, so the row is inserted and then closed in the same statement block (the same close the auto-close path makes).
    insert into public.payment_refund_reviews (studio_id, attempt_id, appointment_id, stripe_refund_id, stripe_refund_status, amount_cents, currency,
                                               stripe_event_id, stripe_event_created, reason_code)
    values (a.studio_id, a.id, a.appointment_id, p_stripe_refund_id, p_stripe_refund_status, p_amount_cents, p_currency, p_event_id, p_event_created, p_reason_code)
    returning id into v_id;
    update public.payment_refund_reviews
       set resolved_at = now(), closed_code = case p_stripe_refund_status when 'failed' then 'auto_failed' else 'auto_canceled' end
     where id = v_id;
    return query select 'ignored'::text, null::uuid; return;           -- nothing to review (no money moved); the closed row is only the memory of the terminal event
  end if;
  insert into public.payment_refund_reviews (studio_id, attempt_id, appointment_id, stripe_refund_id, stripe_refund_status, amount_cents, currency,
                                             stripe_event_id, stripe_event_created, reason_code)
  values (a.studio_id, a.id, a.appointment_id, p_stripe_refund_id, p_stripe_refund_status, p_amount_cents, p_currency, p_event_id, p_event_created, p_reason_code)
  returning id into v_id;
  -- OPERATOR-ONLY alert (studio NULL: no practitioner policy can read it). Fixed event, fixed message, closed keys; no studio, client or visit.
  insert into public.ops_alerts (severity, event, message, studio_id, route, safe_details)
  values ('critical', 'payment_refund_review_opened', 'A refund was made outside Hone on a split-payment card payment and needs review.', null, '/api/stripe/webhook',
          jsonb_build_object('review_id', v_id, 'attempt_id', a.id, 'stripe_refund_id', p_stripe_refund_id, 'amount_cents', p_amount_cents,
                             'currency', p_currency, 'reason_code', p_reason_code));
  return query select 'flagged'::text, v_id;
end;
$$;

create or replace function public.appointment_has_blocking_dependents(
  p_appointment_id uuid,
  p_studio_id      uuid
)
returns text
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  -- A reschedule successor: reverting resurrects a duplicate booking that the
  -- 23P01 exclusion cannot see, because the successor is at another time.
  if exists (
    select 1 from public.appointments a
     where a.id = p_appointment_id
       and a.studio_id = p_studio_id
       and a.rescheduled_to_appointment_id is not null
  ) then
    return 'rescheduled';
  end if;

  -- An undeleted clinical session already hangs off this appointment.
  if exists (
    select 1 from public.sessions s
     where s.appointment_id = p_appointment_id
       and s.studio_id = p_studio_id
       and s.deleted_at is null
  ) then
    return 'linked_session';
  end if;

  -- Money moved (or is disputed) against this appointment.
  if exists (
    select 1 from public.appointment_payments ap
     where ap.appointment_id = p_appointment_id
       and ap.studio_id = p_studio_id
       and ap.payment_status <> 'method_saved'
  ) then
    return 'payment_state';
  end if;

  -- 0400. Split-payment money (0393/0394): a live bill, a payment in the visit ledger (any state, including a pending transfer that reserves money), or a card
  -- attempt made for a bill. Reverting such a visit to `confirmed` hides its payment controls and stops a bill being made again, while the money stays recorded.
  -- Reuses the existing `payment_state` class, so the repair command and the application already carry its message. Placed before the manual-fee check:
  -- it is the same family as `payment_state`, and the order stays deterministic.
  if exists (
    select 1 from public.visit_bills b
     where b.appointment_id = p_appointment_id and b.studio_id = p_studio_id and b.superseded_at is null
  ) or exists (
    select 1 from public.visit_external_payments x
     where x.appointment_id = p_appointment_id and x.studio_id = p_studio_id
  ) or exists (
    select 1 from public.payment_charge_attempts c
     where c.appointment_id = p_appointment_id and c.studio_id = p_studio_id and c.visit_bill_id is not null
  ) then
    return 'payment_state';
  end if;

  -- A manual fee was attempted against this appointment.
  if exists (
    select 1 from public.manual_fee_charge_attempts m
     where m.appointment_id = p_appointment_id
       and m.studio_id = p_studio_id
  ) then
    return 'manual_fee';
  end if;

  -- The client has already been emailed postcare for this visit.
  if exists (
    select 1 from public.appointments a
     where a.id = p_appointment_id
       and a.studio_id = p_studio_id
       and a.postcare_email_sent_at is not null
  ) then
    return 'postcare_sent';
  end if;

  -- B8/0177 — NEW. A postcare send is claimed and has not settled. The email
  -- may be with the provider right now; reopening the outcome underneath it
  -- would produce aftercare for a visit that is no longer completed.
  if exists (
    select 1 from public.appointments a
     where a.id = p_appointment_id
       and a.studio_id = p_studio_id
       and a.postcare_email_claimed_at is not null
  ) then
    return 'postcare_in_flight';
  end if;

  return null;
end;
$$;

-- CREATE OR REPLACE keeps owner and ACL; the posture is re-stated anyway, naming every verb and every role (0169 doctrine).
revoke all privileges on function public.flag_payment_refund_review(uuid, text, text, integer, text, text, bigint, text, text) from public, anon, authenticated, service_role;
grant execute on function public.flag_payment_refund_review(uuid, text, text, integer, text, text, bigint, text, text) to service_role;
revoke execute on function public.appointment_has_blocking_dependents(uuid, uuid) from public, anon, authenticated;
grant execute on function public.appointment_has_blocking_dependents(uuid, uuid) to service_role;

comment on function public.flag_payment_refund_review(uuid, text, text, integer, text, text, bigint, text, text) is '0394, ordered by (event time, status rank) in 0400. Service role: opens a review for a refund Stripe reports that Hone did not make. Closed fields only; the known/unknown decision is made under the visit lock.';
comment on function public.appointment_has_blocking_dependents(uuid, uuid) is
  'Returns the first blocking-dependent class preventing safe outcome reversal (rescheduled, linked_session, payment_state, manual_fee, postcare_sent, postcare_in_flight), or NULL. 0400 counts split-payment records (a live bill, a visit-ledger payment, a card attempt made for a bill) under payment_state. Order is fixed so the code is deterministic when several apply. Service-role only.';

-- Self-check: the ACL is exactly what it was.
do $$
begin
  if has_function_privilege('anon', 'public.flag_payment_refund_review(uuid,text,text,integer,text,text,bigint,text,text)', 'execute')
     or has_function_privilege('authenticated', 'public.flag_payment_refund_review(uuid,text,text,integer,text,text,bigint,text,text)', 'execute')
     or not has_function_privilege('service_role', 'public.flag_payment_refund_review(uuid,text,text,integer,text,text,bigint,text,text)', 'execute')
     or has_function_privilege('anon', 'public.appointment_has_blocking_dependents(uuid,uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.appointment_has_blocking_dependents(uuid,uuid)', 'execute')
     or not has_function_privilege('service_role', 'public.appointment_has_blocking_dependents(uuid,uuid)', 'execute') then
    raise exception '0400: a function ACL is not the 0394/0177 posture' using errcode = '55000';
  end if;
end;
$$;

commit;
