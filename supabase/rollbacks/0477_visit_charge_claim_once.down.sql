-- Rollback of 0477 (HON-255). Restores claim_session_payment_charge_attempt to its 0187 body byte for byte, restates its grants
-- and comment, and drops the helper. Writes no data. After this, two charges on two charts of one unbilled visit can both be
-- claimed again; the application check (lib/billing/appointment-card-guard.ts) is then the only guard.
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regprocedure('public.visit_card_money_elsewhere(uuid,uuid,uuid,boolean)') is null then
    raise exception '0477 rollback: 0477 is not applied; refusing' using errcode = '55000';
  end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = 'public.claim_session_payment_charge_attempt(uuid,uuid,text)'::regprocedure) <> '4b523b378724c2f2b75a40e94db869d6' then
    raise exception '0477 rollback: the live claim body is not the 0477 body; refusing' using errcode = 'check_violation';
  end if;
end;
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

drop function public.visit_card_money_elsewhere(uuid, uuid, uuid, boolean);

revoke execute on function public.claim_session_payment_charge_attempt(uuid, uuid, text) from public;
revoke execute on function public.claim_session_payment_charge_attempt(uuid, uuid, text) from anon;
revoke execute on function public.claim_session_payment_charge_attempt(uuid, uuid, text) from authenticated;
grant execute on function public.claim_session_payment_charge_attempt(uuid, uuid, text) to service_role;

comment on function public.claim_session_payment_charge_attempt(uuid, uuid, text) is
  'Atomically claims a prepared charge attempt for Stripe execution. Carried forward from 0101 with ONE addition (0187): before any row lock it resolves the attempt''s appointment with a non-locking read, takes the SHARED appointment advisory key, and refuses with settled_externally when a live blocking attestation exists. That is the card-side half of the settlement mutual exclusion; the settlement side refuses when this side already holds money. An attempt with no resolvable appointment takes no lock and is unaffected, because settlement is appointment-anchored and has nothing to collide with. Lock ordering is advisory first, row second. service_role only.';

do $$
begin
  if (select md5(p.prosrc) from pg_proc p where p.oid = 'public.claim_session_payment_charge_attempt(uuid,uuid,text)'::regprocedure) <> '6fdaa813e39daff0eee59154402306e4' then
    raise exception '0477 rollback: the restored claim body is not the 0187 body' using errcode = 'check_violation';
  end if;
end;
$$;

commit;
