-- 0477. One card charge per unbilled visit, decided inside the claim (Linear HON-255).
--
-- THE DEFECT. claim_session_payment_charge_attempt (0187) refuses a second active charge on the SAME chart (the 0394 partial
-- unique index on session_id) but not on ANOTHER chart of the same visit. A visit can have several charts: a deleted chart and
-- its replacement, or a chart opened from Dashboard checkout and one from the chart page. The application check added by #2247
-- (lib/billing/appointment-card-guard.ts) reads before any lock, so two charges started at the same instant on two charts both
-- pass it, both claim, and both reach Stripe. tests/db/hon255-visit-charge-claim.db.test.ts reproduces it on 0476 and below.
--
-- THE FIX. The claim already takes the visit's advisory key (appointment_settlement_lock_key, shared with the settlement
-- commands and the webhook reconciliation). Under that key, before the ready -> pending_stripe update, a session payment on an
-- unbilled visit is refused when another session payment of the same visit holds card money:
--   * pending_stripe (money in flight);
--   * ready carrying a PaymentIntent id or a charged_at (something reached Stripe);
--   * succeeded and not fully refunded.
-- The visit is resolved as coalesce(attempt.appointment_id, chart.appointment_id), with deleted charts included, which is the
-- resolution 0187 already uses. A prepared row that never reached Stripe does not block (prepare stays cheap; only one of two
-- prepared rows can be claimed). A definite decline (failed), a cancelled row and a full refund free the visit. Billed (split)
-- rows are untouched on both sides: the 0394 BEFORE INSERT money rule already caps them under the same key.
--
-- WHY NOT A UNIQUE INDEX. The visit of a row is resolved through its chart, which an index cannot express, and "fully refunded"
-- frees the visit without changing the row's status. An index would also fail to build on any database that already holds two
-- charges for one visit.
--
-- RESULT CODE. A refusal returns the EXISTING 'not_ready' result with the row unchanged. Every deployed application already
-- treats 'not_ready' as "blocked, nothing charged" and never calls Stripe for it. A new result code would fall through to the
-- Stripe call in an application that predates it.
--
-- ORDER: deploy-first-compatible (the old and the new application both work whether or not this migration is in production; the receipt names the tests that prove it)
-- Applying this before the application change ships blocks the second charge with the generic "not in a chargeable state"
-- message. The application change in the same PR explains the refusal and only lets claimed or already_pending reach Stripe.
--
-- ROLLBACK. supabase/rollbacks/0477_visit_charge_claim_once.down.sql restores the 0187 body byte for byte and drops the helper.
-- No data is written by this migration or by its rollback.
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regprocedure('public.claim_session_payment_charge_attempt(uuid,uuid,text)') is null
     or to_regprocedure('public.appointment_settlement_lock_key(uuid)') is null
     or to_regprocedure('public.appointment_has_blocking_settlement(uuid,uuid)') is null
     or not exists (select 1 from information_schema.columns where table_schema = 'public'
                     and table_name = 'payment_charge_attempts' and column_name = 'visit_bill_id') then
    raise exception '0477: a function or column this migration builds on is missing' using errcode = 'check_violation';
  end if;
  if to_regprocedure('public.visit_card_money_elsewhere(uuid,uuid,uuid,boolean)') is not null then
    raise exception '0477: public.visit_card_money_elsewhere already exists' using errcode = 'check_violation';
  end if;
  -- The live claim body must be exactly the 0187 body this file was written against.
  if (select md5(p.prosrc) from pg_proc p where p.oid = 'public.claim_session_payment_charge_attempt(uuid,uuid,text)'::regprocedure) <> '6fdaa813e39daff0eee59154402306e4' then
    raise exception '0477: the live claim body is not the 0187 body; refusing' using errcode = 'check_violation';
  end if;
end;
$$;

-- Card money another session payment of this unbilled visit holds. Same money test as appointment_has_live_card_money (0187)
-- and lib/billing/appointment-card-guard.ts with countPrepared=false; it differs only in leaving out the attempt being claimed
-- and billed rows. Livemode: live money always counts; test money counts only against a test-mode claim.
create function public.visit_card_money_elsewhere(
  p_studio_id uuid,
  p_appointment_id uuid,
  p_attempt_id uuid,
  p_livemode boolean
)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select exists (
    select 1
      from public.payment_charge_attempts a
      left join public.sessions s
        on s.id = a.session_id
       and s.studio_id = a.studio_id
     where a.studio_id = p_studio_id
       and a.id <> p_attempt_id
       and a.charge_reason = 'session_payment'
       and a.visit_bill_id is null
       and (a.stripe_livemode = true or p_livemode = false)
       and coalesce(a.appointment_id, s.appointment_id) = p_appointment_id
       and (
         a.status = 'pending_stripe'
         or (a.status = 'ready'
             and (a.stripe_payment_intent_id is not null or a.charged_at is not null))
         or (a.status = 'succeeded'
             and not (a.refund_status = 'succeeded'
                      and coalesce(a.refund_amount_cents, 0) >= a.amount_cents))
       )
  );
$$;

create or replace function public.claim_session_payment_charge_attempt(
  p_attempt_id        uuid,
  p_practitioner_id   uuid,
  p_idempotency_key   text
) returns table (
  result                              text,
  attempt_id                          uuid,
  studio_id                           uuid,
  client_id                           uuid,
  session_id                          uuid,
  appointment_id                      uuid,
  charge_reason                       text,
  amount_cents                        integer,
  currency                            text,
  client_payment_method_id            uuid,
  card_authorization_signature_id     uuid,
  stripe_account_id                   text,
  stripe_customer_id                  text,
  stripe_payment_method_id            text,
  stripe_payment_intent_id            text,
  stripe_idempotency_key              text,
  status_before_claim                 text,
  updated_at                          timestamptz
)
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_row public.payment_charge_attempts%rowtype;
  v_role text;
  v_appointment_id uuid;
begin
  if p_attempt_id is null then
    return query select 'not_found'::text, null::uuid, null::uuid, null::uuid,
      null::uuid, null::uuid, null::text, null::integer, null::text, null::uuid,
      null::uuid, null::text, null::text, null::text, null::text, null::text,
      null::text, null::timestamptz;
    return;
  end if;
  if p_idempotency_key is null or length(trim(p_idempotency_key)) = 0 then
    return query select 'not_found'::text, null::uuid, null::uuid, null::uuid,
      null::uuid, null::uuid, null::text, null::integer, null::text, null::uuid,
      null::uuid, null::text, null::text, null::text, null::text, null::text,
      null::text, null::timestamptz;
    return;
  end if;

  -- 0187. NON-LOCKING resolution of the appointment, so the advisory key can be
  -- computed BEFORE the `for update` below. Advisory first, row second.
  select coalesce(a.appointment_id, s.appointment_id)
    into v_appointment_id
    from public.payment_charge_attempts a
    left join public.sessions s
      on s.id = a.session_id
     and s.studio_id = a.studio_id
   where a.id = p_attempt_id;

  if v_appointment_id is not null then
    perform pg_advisory_xact_lock(public.appointment_settlement_lock_key(v_appointment_id));

    -- 0187. THE OTHER HALF OF THE MUTUAL EXCLUSION. A visit already recorded as
    -- paid in cash, by e-transfer, another way, or waived must not also be
    -- charged. `still_owes` deliberately does not block — see
    -- appointment_has_blocking_settlement.
    if public.appointment_has_blocking_settlement(
         (select a.studio_id from public.payment_charge_attempts a where a.id = p_attempt_id),
         v_appointment_id) then
      return query select 'settled_externally'::text, p_attempt_id, null::uuid,
        null::uuid, null::uuid, v_appointment_id, null::text, null::integer,
        null::text, null::uuid, null::uuid, null::text, null::text, null::text,
        null::text, null::text, null::text, null::timestamptz;
      return;
    end if;
  end if;

  select * into v_row
    from public.payment_charge_attempts pca
   where pca.id = p_attempt_id
   for update;
  if not found then
    return query select 'not_found'::text, null::uuid, null::uuid, null::uuid,
      null::uuid, null::uuid, null::text, null::integer, null::text, null::uuid,
      null::uuid, null::text, null::text, null::text, null::text, null::text,
      null::text, null::timestamptz;
    return;
  end if;
  -- Reason guard (0083): the three canonical charge reasons. Any
  -- other reason refuses; fee rows claim through the same audited
  -- path as session payments.
  if v_row.charge_reason not in ('session_payment', 'no_show_fee', 'late_cancellation_fee') then
    return query select 'not_ready'::text, v_row.id, v_row.studio_id,
      v_row.client_id, v_row.session_id, v_row.appointment_id,
      v_row.charge_reason, v_row.amount_cents, v_row.currency,
      v_row.client_payment_method_id, v_row.card_authorization_signature_id,
      v_row.stripe_account_id, v_row.stripe_customer_id,
      v_row.stripe_payment_method_id, v_row.stripe_payment_intent_id,
      v_row.stripe_idempotency_key, v_row.status, v_row.updated_at;
    return;
  end if;

  -- PR #322: the live-mode refusal (`if v_row.stripe_livemode <> false then
  -- return not_ready`) that was here (0075/0083) is REMOVED so the RPC can
  -- claim live rows once they exist. Live charging is still blocked at runtime
  -- (executor live_mode_blocked + prepare-insert writes livemode=false) and env
  -- (STRIPE_ALLOW_LIVE_MODE unset). No live row is created until PR #323/#324.

  -- Practitioner must be active in the row's studio. The application
  -- already verifies the session practitioner belongs to a studio,
  -- but we re-check here so the RPC is safe even if a future caller
  -- forgets to pre-check.
  select pr.role into v_role
    from public.practitioners pr
   where pr.id = p_practitioner_id
     and pr.studio_id = v_row.studio_id
     and pr.active = true;
  if not found then
    return query select 'not_authorized'::text, v_row.id, v_row.studio_id,
      v_row.client_id, v_row.session_id, v_row.appointment_id,
      v_row.charge_reason, v_row.amount_cents, v_row.currency,
      v_row.client_payment_method_id, v_row.card_authorization_signature_id,
      v_row.stripe_account_id, v_row.stripe_customer_id,
      v_row.stripe_payment_method_id, v_row.stripe_payment_intent_id,
      v_row.stripe_idempotency_key, v_row.status, v_row.updated_at;
    return;
  end if;

  -- Already-succeeded short circuit. The caller surfaces the success
  -- without touching Stripe.
  if v_row.status = 'succeeded' then
    return query select 'already_succeeded'::text, v_row.id, v_row.studio_id,
      v_row.client_id, v_row.session_id, v_row.appointment_id,
      v_row.charge_reason, v_row.amount_cents, v_row.currency,
      v_row.client_payment_method_id, v_row.card_authorization_signature_id,
      v_row.stripe_account_id, v_row.stripe_customer_id,
      v_row.stripe_payment_method_id, v_row.stripe_payment_intent_id,
      v_row.stripe_idempotency_key, v_row.status, v_row.updated_at;
    return;
  end if;

  -- Already-pending: caller runs the reconciliation path. We return
  -- the existing PI id + idempotency key so the action does not need
  -- a separate SELECT.
  if v_row.status = 'pending_stripe' then
    return query select 'already_pending'::text, v_row.id, v_row.studio_id,
      v_row.client_id, v_row.session_id, v_row.appointment_id,
      v_row.charge_reason, v_row.amount_cents, v_row.currency,
      v_row.client_payment_method_id, v_row.card_authorization_signature_id,
      v_row.stripe_account_id, v_row.stripe_customer_id,
      v_row.stripe_payment_method_id, v_row.stripe_payment_intent_id,
      v_row.stripe_idempotency_key, v_row.status, v_row.updated_at;
    return;
  end if;

  -- Any other non-'ready' status (blocked / cancelled / failed) is
  -- not retryable in this PR. Failed retries are a future design.
  if v_row.status <> 'ready' then
    return query select 'not_ready'::text, v_row.id, v_row.studio_id,
      v_row.client_id, v_row.session_id, v_row.appointment_id,
      v_row.charge_reason, v_row.amount_cents, v_row.currency,
      v_row.client_payment_method_id, v_row.card_authorization_signature_id,
      v_row.stripe_account_id, v_row.stripe_customer_id,
      v_row.stripe_payment_method_id, v_row.stripe_payment_intent_id,
      v_row.stripe_idempotency_key, v_row.status, v_row.updated_at;
    return;
  end if;

  -- 'ready' with a non-null stripe_payment_intent_id should be
  -- structurally impossible (we never set the PI id without also
  -- transitioning to pending_stripe), but if it ever happens we
  -- refuse rather than overwrite.
  if v_row.stripe_payment_intent_id is not null then
    return query select 'not_ready'::text, v_row.id, v_row.studio_id,
      v_row.client_id, v_row.session_id, v_row.appointment_id,
      v_row.charge_reason, v_row.amount_cents, v_row.currency,
      v_row.client_payment_method_id, v_row.card_authorization_signature_id,
      v_row.stripe_account_id, v_row.stripe_customer_id,
      v_row.stripe_payment_method_id, v_row.stripe_payment_intent_id,
      v_row.stripe_idempotency_key, v_row.status, v_row.updated_at;
    return;
  end if;

  -- 0477 (HON-255). ONE CARD CHARGE PER UNBILLED VISIT, decided under the appointment advisory key taken above, so two claims
  -- for the same visit are serialized and the second one sees the first one's pending_stripe row. Only a 'ready' row on its way
  -- to Stripe reaches this point: already_succeeded and already_pending returned earlier, so a replay of this attempt's own
  -- claim still reconciles. A billed (split) row is left to the 0394 money rule, which is applied when the row is inserted.
  -- Refused as 'not_ready', a result every deployed application already treats as "nothing charged".
  if v_appointment_id is not null
     and v_row.charge_reason = 'session_payment'
     and v_row.visit_bill_id is null
     and public.visit_card_money_elsewhere(v_row.studio_id, v_appointment_id, v_row.id, v_row.stripe_livemode) then
    return query select 'not_ready'::text, v_row.id, v_row.studio_id,
      v_row.client_id, v_row.session_id, v_row.appointment_id,
      v_row.charge_reason, v_row.amount_cents, v_row.currency,
      v_row.client_payment_method_id, v_row.card_authorization_signature_id,
      v_row.stripe_account_id, v_row.stripe_customer_id,
      v_row.stripe_payment_method_id, v_row.stripe_payment_intent_id,
      v_row.stripe_idempotency_key, v_row.status, v_row.updated_at;
    return;
  end if;

  -- Claim. The conditional UPDATE on status='ready' is the second
  -- (belt + braces) protection on top of the row lock above; the
  -- partial unique on stripe_idempotency_key adds a third in case
  -- two simultaneous claims somehow both pass the FOR UPDATE.
  update public.payment_charge_attempts
     set status                 = 'pending_stripe',
         stripe_idempotency_key = p_idempotency_key,
         updated_at             = now()
   where id     = p_attempt_id
     and status = 'ready';

  -- Re-read the row so we return the updated_at the caller can use
  -- for the "recent claim" reconciliation window.
  select * into v_row
    from public.payment_charge_attempts pca
   where pca.id = p_attempt_id;

  return query select 'claimed'::text, v_row.id, v_row.studio_id,
    v_row.client_id, v_row.session_id, v_row.appointment_id,
    v_row.charge_reason, v_row.amount_cents, v_row.currency,
    v_row.client_payment_method_id, v_row.card_authorization_signature_id,
    v_row.stripe_account_id, v_row.stripe_customer_id,
    v_row.stripe_payment_method_id, v_row.stripe_payment_intent_id,
    v_row.stripe_idempotency_key, 'ready'::text, v_row.updated_at;
end;
$$;


revoke all privileges on function public.visit_card_money_elsewhere(uuid, uuid, uuid, boolean) from public;
revoke all privileges on function public.visit_card_money_elsewhere(uuid, uuid, uuid, boolean) from anon;
revoke all privileges on function public.visit_card_money_elsewhere(uuid, uuid, uuid, boolean) from authenticated;
revoke all privileges on function public.visit_card_money_elsewhere(uuid, uuid, uuid, boolean) from service_role;

-- The signature is unchanged, so `create or replace` keeps the ACL; it is restated so this file states the final posture.
revoke execute on function public.claim_session_payment_charge_attempt(uuid, uuid, text) from public;
revoke execute on function public.claim_session_payment_charge_attempt(uuid, uuid, text) from anon;
revoke execute on function public.claim_session_payment_charge_attempt(uuid, uuid, text) from authenticated;
grant execute on function public.claim_session_payment_charge_attempt(uuid, uuid, text) to service_role;

comment on function public.visit_card_money_elsewhere(uuid, uuid, uuid, boolean) is
  '0477 (HON-255). True when a session payment of this unbilled visit other than p_attempt_id holds card money: pending_stripe, ready with Stripe evidence, or succeeded and not fully refunded. The visit is resolved through the chart, deleted charts included. Billed rows are excluded. Called only by claim_session_payment_charge_attempt under the visit advisory key. Granted to nobody.';

comment on function public.claim_session_payment_charge_attempt(uuid, uuid, text) is
  'Atomically claims a prepared charge attempt for Stripe execution. 0187: before any row lock it resolves the attempt''s appointment with a non-locking read, takes the SHARED appointment advisory key, and refuses with settled_externally when a live blocking attestation exists. 0477 (HON-255): under the same key, a session payment on an unbilled visit is refused with not_ready when another session payment of that visit, on any chart including a deleted one, holds card money; a replay of the attempt''s own claim still returns already_pending or already_succeeded. An attempt with no resolvable appointment takes no lock and is unaffected. Lock ordering is advisory first, row second. service_role only.';

do $$
begin
  if (select md5(p.prosrc) from pg_proc p where p.oid = 'public.claim_session_payment_charge_attempt(uuid,uuid,text)'::regprocedure) <> '4b523b378724c2f2b75a40e94db869d6' then
    raise exception '0477: the claim body after replace is not the 0477 body' using errcode = 'check_violation';
  end if;
end;
$$;

commit;
