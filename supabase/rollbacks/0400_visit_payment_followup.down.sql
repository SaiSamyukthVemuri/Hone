-- 0400 DOWN: restore the 0394 flag_payment_refund_review body and the 0177 appointment_has_blocking_dependents body, verbatim. Rewrites no data and
-- refuses nothing: both are pure functions of the rows. After it, a tied refund event can regress a settled review again and a paid split visit can be
-- reverted again (the application guard still refuses the latter).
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
    if v_review.resolved_at is null and p_event_created >= v_review.stripe_event_created then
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
  if p_stripe_refund_status in ('failed', 'canceled') then
    return query select 'ignored'::text, null::uuid; return;
  end if;
  if a.refund_status = 'succeeded' then
    return query select 'covered'::text, null::uuid; return;           -- the whole payment is already back; nothing to acknowledge
  end if;
  if exists (select 1 from public.payment_refunds r where r.stripe_refund_id = p_stripe_refund_id) or a.stripe_refund_id = p_stripe_refund_id then
    return query select 'known'::text, null::uuid; return;
  end if;
  if p_hone_refund_id is not null and p_hone_refund_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    v_hone := p_hone_refund_id::uuid;
    if exists (select 1 from public.payment_refunds r where r.id = v_hone and r.attempt_id = a.id and r.studio_id = a.studio_id and not r.legacy
                  and r.status = 'pending_stripe' and r.amount_cents = p_amount_cents and r.currency = p_currency) then
      return query select 'known'::text, null::uuid; return;
    end if;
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

revoke all privileges on function public.flag_payment_refund_review(uuid, text, text, integer, text, text, bigint, text, text) from public, anon, authenticated, service_role;
grant execute on function public.flag_payment_refund_review(uuid, text, text, integer, text, text, bigint, text, text) to service_role;
revoke execute on function public.appointment_has_blocking_dependents(uuid, uuid) from public, anon, authenticated;
grant execute on function public.appointment_has_blocking_dependents(uuid, uuid) to service_role;
comment on function public.flag_payment_refund_review(uuid, text, text, integer, text, text, bigint, text, text) is '0394. Service role: opens a review for a refund Stripe reports that Hone did not make. Closed fields only; the known/unknown decision is made under the visit lock.';
comment on function public.appointment_has_blocking_dependents(uuid, uuid) is
  'Returns the first blocking-dependent class preventing safe outcome reversal (rescheduled, linked_session, payment_state, manual_fee, postcare_sent, postcare_in_flight), or NULL. Order is fixed so the code is deterministic when several apply; B8/0177 appended postcare_in_flight LAST so an already-sent visit still reports postcare_sent during a resend. Service-role only.';

commit;
