-- 0459 (HON-196): the one audited way to record a card charge Hone marked FAILED that Stripe later shows as PAID.
--
-- APPLY AFTER 0438. This file replaces 0438's guard function (public.payment_charge_attempts_status_transition_guard), so 0438 must already be on
-- production. A preamble refuses to run without it.
-- ORDER: apply this BEFORE the application change ships
--
-- WHY. Hone never re-confirms an intent and every success writer acts only on a waiting charge, so no Hone path causes this (#2128). It can still
-- happen from outside Hone (someone confirms the intent again in the studio's Stripe account). A Stripe success on a failed row raises the critical
-- alert payment_intent_succeeded_local_terminal_mismatch and changes nothing; after 0438 nobody can correct the row without disabling the guard.
-- Sam, 7 Dec: never keep money while the record says failed.
--
-- WHAT IT DOES.
--   1. public.payment_charge_repairs: one append-only audit row per repaired attempt (who, when, why, the Stripe evidence, the prior failure).
--      The account, customer, mode, amount and currency are not copied into columns: the command requires them equal to the attempt row, and the
--      full verified evidence is kept as stripe_evidence. (A money-shaped copy would also widen 0214's jurisdiction history universe for no new fact.)
--      RLS on with no policy; every privilege revoked from public, anon, authenticated AND service_role, then SELECT granted back to service_role.
--      Only the definer command below writes it. A trigger refuses UPDATE, DELETE and TRUNCATE for everyone, the owner included.
--   2. The 0438 guard, replaced (create or replace; the trigger is untouched): every 0438 move is kept, and failed -> succeeded is allowed ONLY when a
--      repair row for that attempt was written in the SAME transaction (txid). cancelled -> succeeded and blocked -> succeeded stay refused: those
--      are settled-elsewhere cases, resolved by a refund. The guard becomes SECURITY DEFINER so it can read the closed audit table whoever updates.
--   3. public.repair_failed_charge_as_paid(attempt, operator, reason, evidence), SECURITY DEFINER, service_role only. It takes the appointment
--      advisory key and then the row lock (the 0187 order, so it cannot race the webhook, the claim or a settlement), and refuses, changing nothing:
--        not_failed / already_repaired   the row is not failed (already_repaired when this command already moved it);
--        identity_mismatch               the evidence is not exactly this charge (studio, account, mode, customer, intent, amount, currency, a charge,
--                                        an intent status of succeeded, nothing refunded) or the row never reached Stripe;
--        collected_elsewhere             another card attempt for the same visit is in flight or succeeded, or a non-card settlement is recorded;
--        billed_after_failure            the visit's live bill was created after this card attempt failed, so the attempt carries no bill and the
--                                        bill would never count it (refund instead);
--        exceeds_balance                 the visit has a live bill and this amount no longer fits its balance (visit_payment_refusal).
--      Otherwise it writes the audit row and moves the row to succeeded with charged_at = Stripe's charge time, so statements and the export land on
--      the right day. A repaired row is an ordinary succeeded row: balance, refunds, receipts and the export read it unchanged.
--
-- Rollback (EMERGENCY ONLY): supabase/rollbacks/0459_failed_charge_repair.down.sql. It refuses while any repair is recorded.

begin;

set local lock_timeout = '5s';

do $guard$
begin
  if pg_catalog.to_regclass('public.payment_charge_attempts') is null then
    raise exception '0459 refuses to run: public.payment_charge_attempts is missing';
  end if;
  if pg_catalog.to_regprocedure('public.payment_charge_attempts_status_transition_guard()') is null
     or not exists (select 1 from pg_catalog.pg_trigger t
                     where t.tgrelid = 'public.payment_charge_attempts'::regclass
                       and t.tgname = 'payment_charge_attempts_status_transition_guard' and not t.tgisinternal) then
    raise exception '0459 refuses to run: 0438 (the charge status guard) is not applied';
  end if;
  if pg_catalog.to_regclass('public.payment_charge_repairs') is not null
     or pg_catalog.to_regprocedure('public.repair_failed_charge_as_paid(uuid, uuid, text, jsonb)') is not null then
    raise exception '0459 refuses to run: an object it creates already exists';
  end if;
end
$guard$;

create table public.payment_charge_repairs (
  id uuid primary key default gen_random_uuid(),
  attempt_id uuid not null unique references public.payment_charge_attempts (id) on delete restrict,
  studio_id uuid not null,
  repaired_by uuid not null,
  reason text not null check (char_length(btrim(reason)) between 1 and 500),
  stripe_payment_intent_id text not null check (char_length(stripe_payment_intent_id) > 0),
  stripe_charge_id text not null check (char_length(stripe_charge_id) > 0),
  stripe_charged_at timestamptz not null,
  stripe_evidence jsonb not null check (jsonb_typeof(stripe_evidence) = 'object'),
  prior_failure_code text,
  prior_failed_at timestamptz,
  repaired_at timestamptz not null default now(),
  txid bigint not null default pg_catalog.txid_current()
);

comment on table public.payment_charge_repairs is
  '0459 (HON-196). Append-only audit: one row per charge attempt recorded as paid after Hone marked it failed and Stripe showed it succeeded. Written only by repair_failed_charge_as_paid.';

alter table public.payment_charge_repairs enable row level security;
revoke all on table public.payment_charge_repairs from public, anon, authenticated, service_role;
grant select on table public.payment_charge_repairs to service_role;

create function public.payment_charge_repairs_append_only() returns trigger
language plpgsql set search_path = pg_catalog, pg_temp
as $$
begin
  raise exception 'payment_charge_repairs is append-only: a repair record is never changed or removed' using errcode = 'check_violation';
end;
$$;
revoke all privileges on function public.payment_charge_repairs_append_only() from public, anon, authenticated, service_role;

create trigger payment_charge_repairs_append_only before update or delete on public.payment_charge_repairs
  for each row execute function public.payment_charge_repairs_append_only();
create trigger payment_charge_repairs_no_truncate before truncate on public.payment_charge_repairs
  for each statement execute function public.payment_charge_repairs_append_only();

create or replace function public.payment_charge_attempts_status_transition_guard() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp
as $$
begin
  if new.status is distinct from old.status
     and not ((old.status = 'ready' and new.status in ('pending_stripe', 'succeeded', 'failed', 'cancelled', 'blocked'))
           or (old.status = 'pending_stripe' and new.status in ('succeeded', 'failed'))
           or (old.status = 'failed' and new.status = 'succeeded'
               and exists (select 1 from public.payment_charge_repairs r where r.attempt_id = new.id and r.txid = pg_catalog.txid_current()))) then
    raise exception 'payment_charge_attempts: status cannot move from % to %', old.status, new.status
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
revoke all privileges on function public.payment_charge_attempts_status_transition_guard() from public, anon, authenticated, service_role;

create function public.repair_failed_charge_as_paid(p_attempt_id uuid, p_operator_id uuid, p_reason text, p_evidence jsonb)
returns table (result text, attempt_id uuid, studio_id uuid, appointment_id uuid)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare
  v_appointment uuid;
  v_row public.payment_charge_attempts%rowtype;
  v_charged_at timestamptz;
  v_charge text := nullif(btrim(p_evidence->>'charge_id'), '');
  v_refusal text;
  v_fee constant text[] := array['late_cancellation_fee', 'no_show_fee'];
begin
  if p_attempt_id is null then
    return query select 'not_found'::text, null::uuid, null::uuid, null::uuid; return;
  end if;

  select coalesce(a.appointment_id, s.appointment_id) into v_appointment
    from public.payment_charge_attempts a
    left join public.sessions s on s.id = a.session_id and s.studio_id = a.studio_id
   where a.id = p_attempt_id;
  if v_appointment is not null then
    perform pg_advisory_xact_lock(public.appointment_settlement_lock_key(v_appointment));
  end if;

  select * into v_row from public.payment_charge_attempts a where a.id = p_attempt_id for update;
  if not found then
    return query select 'not_found'::text, null::uuid, null::uuid, null::uuid; return;
  end if;

  if v_row.status <> 'failed' then
    if v_row.status = 'succeeded' and exists (select 1 from public.payment_charge_repairs r where r.attempt_id = v_row.id) then
      return query select 'already_repaired'::text, v_row.id, v_row.studio_id, v_appointment; return;
    end if;
    return query select 'not_failed'::text, v_row.id, v_row.studio_id, v_appointment; return;
  end if;

  if p_operator_id is null or nullif(btrim(p_reason), '') is null or char_length(btrim(p_reason)) > 500
     or jsonb_typeof(p_evidence) is distinct from 'object' then
    return query select 'invalid_input'::text, v_row.id, v_row.studio_id, v_appointment; return;
  end if;

  begin
    v_charged_at := case when coalesce(p_evidence->>'charged_at', '') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T' then (p_evidence->>'charged_at')::timestamptz end;
  exception when others then
    v_charged_at := null;
  end;

  if nullif(v_row.stripe_payment_intent_id, '') is null or nullif(v_row.stripe_account_id, '') is null or nullif(v_row.stripe_customer_id, '') is null
     or p_evidence->>'studio_id' is distinct from v_row.studio_id::text
     or p_evidence->>'stripe_account_id' is distinct from v_row.stripe_account_id
     or jsonb_typeof(p_evidence->'livemode') is distinct from 'boolean' or (p_evidence->>'livemode')::boolean is distinct from v_row.stripe_livemode
     or p_evidence->>'customer_id' is distinct from v_row.stripe_customer_id
     or p_evidence->>'payment_intent_id' is distinct from v_row.stripe_payment_intent_id
     or p_evidence->>'payment_intent_status' is distinct from 'succeeded'
     or p_evidence->>'amount_received_cents' is distinct from v_row.amount_cents::text
     or p_evidence->>'amount_refunded_cents' is distinct from '0'
     or p_evidence->>'currency' is distinct from v_row.currency
     or v_charge is null
     or (v_row.stripe_charge_id is not null and v_row.stripe_charge_id is distinct from v_charge)
     or v_charged_at is null then
    return query select 'identity_mismatch'::text, v_row.id, v_row.studio_id, v_appointment; return;
  end if;

  if v_appointment is not null and public.appointment_has_blocking_settlement(v_row.studio_id, v_appointment) then
    return query select 'collected_elsewhere'::text, v_row.id, v_row.studio_id, v_appointment; return;
  end if;

  if v_row.visit_bill_id is null and exists (
       select 1 from public.payment_charge_attempts o
        where o.id <> v_row.id and o.studio_id = v_row.studio_id and o.stripe_livemode = v_row.stripe_livemode
          and o.status in ('ready', 'pending_stripe', 'succeeded')
          and ((v_row.charge_reason = 'session_payment' and o.charge_reason = 'session_payment' and v_row.session_id is not null and o.session_id = v_row.session_id)
            or (v_row.charge_reason = any (v_fee) and o.charge_reason = any (v_fee) and v_appointment is not null and o.appointment_id = v_appointment))) then
    return query select 'collected_elsewhere'::text, v_row.id, v_row.studio_id, v_appointment; return;
  end if;

  if v_row.charge_reason = 'session_payment' and v_row.visit_bill_id is null and v_appointment is not null
     and exists (select 1 from public.visit_bills b where b.studio_id = v_row.studio_id and b.appointment_id = v_appointment and b.superseded_at is null) then
    return query select 'billed_after_failure'::text, v_row.id, v_row.studio_id, v_appointment; return;
  end if;

  if v_row.charge_reason = 'session_payment' and v_appointment is not null
     and exists (select 1 from public.visit_bills b where b.studio_id = v_row.studio_id and b.appointment_id = v_appointment and b.superseded_at is null) then
    v_refusal := public.visit_payment_refusal(v_row.studio_id, v_appointment, v_row.amount_cents, v_row.stripe_livemode is true);
    if v_refusal is not null then
      return query select 'exceeds_balance'::text, v_row.id, v_row.studio_id, v_appointment; return;
    end if;
  end if;

  insert into public.payment_charge_repairs (attempt_id, studio_id, repaired_by, reason, stripe_payment_intent_id, stripe_charge_id, stripe_charged_at,
                                             stripe_evidence, prior_failure_code, prior_failed_at)
  values (v_row.id, v_row.studio_id, p_operator_id, btrim(p_reason), v_row.stripe_payment_intent_id, v_charge, v_charged_at,
          p_evidence, v_row.failure_code, v_row.failed_at);

  update public.payment_charge_attempts a
     set status = 'succeeded',
         charged_at = v_charged_at,
         stripe_charge_id = coalesce(a.stripe_charge_id, v_charge),
         failure_code = null,
         failure_message_safe = null,
         failed_at = null
   where a.id = v_row.id and a.status = 'failed';

  return query select 'repaired'::text, v_row.id, v_row.studio_id, v_appointment;
end;
$$;

comment on function public.repair_failed_charge_as_paid(uuid, uuid, text, jsonb) is
  '0459 (HON-196). Service-role only. Records a FAILED card attempt as succeeded when the caller supplies Stripe evidence that exactly this charge succeeded, unrefunded, and the visit was not collected another way. Writes one append-only audit row. Results: repaired, already_repaired, not_failed, not_found, invalid_input, identity_mismatch, collected_elsewhere, billed_after_failure, exceeds_balance.';

revoke all privileges on function public.repair_failed_charge_as_paid(uuid, uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.repair_failed_charge_as_paid(uuid, uuid, text, jsonb) to service_role;

do $after$
declare
  v_role text;
  v_priv text;
begin
  if not exists (select 1 from pg_catalog.pg_class c where c.oid = 'public.payment_charge_repairs'::regclass and c.relrowsecurity) then
    raise exception '0459 refuses to commit: row-level security is not on for payment_charge_repairs';
  end if;
  if exists (select 1 from pg_catalog.pg_policy p where p.polrelid = 'public.payment_charge_repairs'::regclass) then
    raise exception '0459 refuses to commit: payment_charge_repairs has a policy';
  end if;
  foreach v_role in array array['anon', 'authenticated'] loop
    foreach v_priv in array array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger'] loop
      if pg_catalog.has_table_privilege(v_role, 'public.payment_charge_repairs', v_priv) then
        raise exception '0459 refuses to commit: % holds % on payment_charge_repairs', v_role, v_priv;
      end if;
    end loop;
    if pg_catalog.has_function_privilege(v_role, 'public.repair_failed_charge_as_paid(uuid, uuid, text, jsonb)', 'execute') then
      raise exception '0459 refuses to commit: % can execute repair_failed_charge_as_paid', v_role;
    end if;
  end loop;
  foreach v_priv in array array['insert', 'update', 'delete', 'truncate'] loop
    if pg_catalog.has_table_privilege('service_role', 'public.payment_charge_repairs', v_priv) then
      raise exception '0459 refuses to commit: service_role holds % on payment_charge_repairs', v_priv;
    end if;
  end loop;
  if not pg_catalog.has_function_privilege('service_role', 'public.repair_failed_charge_as_paid(uuid, uuid, text, jsonb)', 'execute') then
    raise exception '0459 refuses to commit: service_role cannot execute repair_failed_charge_as_paid';
  end if;
  foreach v_role in array array['anon', 'authenticated', 'service_role'] loop
    if pg_catalog.has_function_privilege(v_role, 'public.payment_charge_attempts_status_transition_guard()', 'execute') then
      raise exception '0459 refuses to commit: % can execute the status guard', v_role;
    end if;
  end loop;
end
$after$;

commit;
