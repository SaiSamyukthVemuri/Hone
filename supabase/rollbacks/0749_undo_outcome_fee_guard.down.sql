-- 0749 DOWN: restores the 0400 body, comment and rights of appointment_has_blocking_dependents. Writes no data.
-- After it, a cancellation or no-show with a charged fee can be undone again.
begin;
set local lock_timeout = '5s';

do $$
begin
  if (select md5(p.prosrc) from pg_proc p where p.oid = 'public.appointment_has_blocking_dependents(uuid,uuid)'::regprocedure) <> '4922b4bcc38dcb258d9e2bd2337b758f' then
    raise exception '0749 down: the live function is not the 0749 body; refusing' using errcode = 'check_violation';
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
  'Returns the first blocking-dependent class preventing safe outcome reversal (rescheduled, linked_session, payment_state, manual_fee, postcare_sent, postcare_in_flight), or NULL. 0400 counts split-payment records (a live bill, a visit-ledger payment, a card attempt made for a bill) under payment_state. Order is fixed so the code is deterministic when several apply. Service-role only.';

commit;
