-- ORDER: apply this BEFORE the application change ships
-- 0749 (HON-92). A cancellation or a no-show cannot be undone while its fee is charged or could still be charged.
--
-- THE GAP. revert_appointment_outcome asks appointment_has_blocking_dependents whether undoing is safe. That function looks at the retired
-- manual_fee_charge_attempts table and, in payment_charge_attempts, only at card payments made for a visit bill. Cancellation and no-show fees are
-- rows in payment_charge_attempts without a bill, so the undo went through and left a confirmed visit with a charged fee for cancelling it.
--
-- THE FIX. One more check in that function, returning the existing class 'manual_fee'. Callers: revert_appointment_outcome, and the application's
-- read for the appointment page. 0745 (edit_appointment), if present, calls it too and refuses most of these fees itself under the same
-- class. It refuses a declined fee that is still open at Stripe only through this check.
--
-- RACES. The undo holds the studio row, then the appointment row, FOR UPDATE. Preparing a fee takes key-share locks on the same two rows in the same
-- order through its foreign keys, so one waits for the other. A prepared fee already blocks the undo, so the claim before a charge needs no new lock.
--
-- SKEW. The old application already maps 'blocked_manual_fee' to a message. No table, row, trigger or signature changes.
-- ROLLBACK: supabase/rollbacks/0749_undo_outcome_fee_guard.down.sql restores the 0400 body.
begin;
set local lock_timeout = '5s';

do $$
begin
  if (select md5(p.prosrc) from pg_proc p where p.oid = 'public.appointment_has_blocking_dependents(uuid,uuid)'::regprocedure) <> '757b482cecce24e494f2919d74870e93' then
    raise exception '0749: the live function is not the 0400 body; refusing' using errcode = 'check_violation';
  end if;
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

  -- 0749. A cancellation or no-show fee that is charged or could still be charged. A failed attempt holds nothing only when no charge is recorded and its
  -- Stripe payment is canceled, or Stripe confirmed that none was created. A fee refunded in full is back with the client; a partial, pending or failed refund still blocks.
  if exists (
    select 1 from public.payment_charge_attempts c
     where c.appointment_id = p_appointment_id
       and c.studio_id = p_studio_id
       and c.charge_reason in ('late_cancellation_fee', 'no_show_fee')
       and c.status <> 'cancelled'
       and not (c.status = 'failed' and c.charged_at is null and c.stripe_charge_id is null
                and (c.stripe_status is not distinct from case when c.stripe_payment_intent_id is null then 'no_intent_created' else 'canceled' end))
       and not (c.status = 'succeeded'
                and c.refund_status is not distinct from 'succeeded'
                and coalesce(c.refund_amount_cents, 0) >= c.amount_cents)
  ) then
    return 'manual_fee';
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

revoke execute on function public.appointment_has_blocking_dependents(uuid, uuid) from public;
revoke execute on function public.appointment_has_blocking_dependents(uuid, uuid) from anon;
revoke execute on function public.appointment_has_blocking_dependents(uuid, uuid) from authenticated;
grant execute on function public.appointment_has_blocking_dependents(uuid, uuid) to service_role;

comment on function public.appointment_has_blocking_dependents(uuid, uuid) is
  'Returns the first blocking-dependent class preventing safe outcome reversal (rescheduled, linked_session, payment_state, manual_fee, postcare_sent, postcare_in_flight), or NULL. 0400 counts split-payment records (a live bill, a visit-ledger payment, a card attempt made for a bill) under payment_state. 0749 counts a cancellation or no-show fee in payment_charge_attempts under manual_fee unless it was cancelled, refunded in full, or failed with no charge recorded and its Stripe payment canceled or confirmed never created. Order is fixed so the code is deterministic when several apply. Service-role only.';

commit;
