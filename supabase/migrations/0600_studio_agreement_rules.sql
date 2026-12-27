-- ORDER: apply this BEFORE the application change ships
-- 0600: what 0599 enforces. New triggers, and two existing functions: the subscription lock of 0526 learns two more
-- causes, and the seat count of 0481 the agreement's number once free access follows a canceled subscription.
--   1. An owner invitation to a studio with an open agreement is accepted only together with that agreement.
--   2. The practitioner seats of the agreement (HN001, the message the team page already knows).
--   3. New bookings and new charts stop when free access is over: agreed free time with its days of grace, or complimentary
--      access that ended after a notice of 90 days. It is the same lock as for an ended subscription: records, export and
--      visits that were booked before stay as they are. Free access that Hone gives after a cancellation opens the studio.
-- No table gets a row and no studio changes when this is applied: without an agreement and without a sent notice the lock
-- answers exactly as before.
-- A studio without an agreement, and a studio whose subscription decides, leaves every one of the new triggers at the first
-- check.
-- Rollback: supabase/rollbacks/0600_studio_agreement_rules.down.sql, at any time.
-- Proved in tests/db/studio-agreement-rules-0600.db.test.ts.
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regclass('public.hone_studio_agreements') is null or to_regprocedure('public.hone_free_access_stops_at(uuid)') is null then
    raise exception '0600 needs 0599' using errcode = '23514';
  end if;
end $$;

create function public.require_agreement_with_owner_invitation() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.hone_studio_agreements a where a.studio_id = new.studio_id and a.state = 'sent')
     and not public.hone_studio_pays(new.studio_id) then
    raise exception using errcode = 'HN010', message = 'agreement_required';
  end if;
  return new;
end $$;
create trigger hone_owner_invitation_agreement before update of status on public.pending_invitations
  for each row when (new.role = 'owner' and new.status = 'accepted' and old.status is distinct from 'accepted')
  execute function public.require_agreement_with_owner_invitation();

create function public.enforce_agreement_seats() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  seats integer;
  used integer;
begin
  -- The row lock makes two people who join at the same moment wait for each other.
  select a.practitioner_limit into seats from public.hone_studio_agreements a
   where a.studio_id = new.studio_id and a.state = 'accepted' for no key update;
  if not found or public.hone_subscription_decides(new.studio_id) then return null; end if;
  select (select count(*) from public.practitioners p where p.studio_id = new.studio_id and p.active)
    + (select count(*) from public.pending_invitations i where i.studio_id = new.studio_id and i.status = 'pending'
       and i.role is distinct from 'receptionist' and i.expires_at > now()) into used;
  if used > seats then
    raise exception using errcode = 'HN001', message = 'practitioner_seat_limit';
  end if;
  return null;
end $$;
create constraint trigger hone_agreement_seat_member_insert after insert on public.practitioners
  deferrable initially deferred for each row when (new.active) execute function public.enforce_agreement_seats();
create constraint trigger hone_agreement_seat_member_update after update of active, studio_id on public.practitioners
  deferrable initially deferred for each row
  when (new.active and (not old.active or new.studio_id is distinct from old.studio_id))
  execute function public.enforce_agreement_seats();
create constraint trigger hone_agreement_seat_invitation_insert after insert on public.pending_invitations
  deferrable initially deferred for each row when (new.status = 'pending' and new.role is distinct from 'receptionist')
  execute function public.enforce_agreement_seats();
create constraint trigger hone_agreement_seat_invitation_update after update of status, role, studio_id on public.pending_invitations
  deferrable initially deferred for each row
  when (new.status = 'pending' and new.role is distinct from 'receptionist' and (old.status is distinct from new.status
    or old.role is distinct from new.role or old.studio_id is distinct from new.studio_id))
  execute function public.enforce_agreement_seats();

-- The lock of an ended or unpaid subscription (0526) also covers a studio whose free access is over. Its own two causes
-- come first and stay word for word the same; only a studio that they do not lock, or that got free access after its
-- cancellation, is asked about free access.
do $$
begin
  if (select md5(prosrc) from pg_catalog.pg_proc where oid = to_regprocedure('public.check_hone_new_work_allowed()'))
     is distinct from '20906a31524b5bd93b61b85e679bbf63' then
    raise exception '0600 needs the 0526 body of check_hone_new_work_allowed' using errcode = '23514';
  end if;
end $$;
create or replace function public.check_hone_new_work_allowed() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  lock_at timestamptz;
  free_access boolean := false;
begin
  -- The lock starts at an EFFECTIVE cancellation (canceled_at) or at the seven-day unpaid
  -- deadline. A pending or retrying cancel request never locks anything.
  select min(x) into lock_at from (
    select a.canceled_at as x from public.hone_signup_attempts a
      where a.studio_id=new.studio_id and a.canceled_at is not null
    union all
    select i.failed_at + interval '168 hours' from public.hone_signup_attempts a
      join public.hone_renewal_invoices i on i.attempt_id=a.id
      where a.studio_id=new.studio_id and i.former_subscription is null and not i.paid and i.failed_at is not null
        and i.voided_at is null
  ) q;
  if lock_at is null or not public.hone_subscription_decides(new.studio_id) then
    lock_at := public.hone_free_access_stops_at(new.studio_id);
    free_access := true;
  end if;
  if lock_at is null or now() < lock_at then return new; end if;
  -- A session for an appointment that existed before the lock is allowed. Entries, laser rows
  -- and blocks have no trigger at all: they belong to a session that already passed this gate.
  if tg_table_name = 'sessions' then
    if new.appointment_id is not null and exists (
      select 1 from public.appointments ap where ap.id=new.appointment_id and ap.created_at < lock_at) then
      return new;
    end if;
  end if;
  raise exception using message = case when free_access then 'free_access_ended'
    when exists (select 1 from public.hone_signup_attempts
    where studio_id=new.studio_id and canceled_at is not null) then 'subscription_canceled'
    else 'subscription_payment_required' end;
end $$;

-- One read of the seat count changes: after a cancellation the agreement's number counts, not the plan's that was paid.
do $migration$
declare
  v_definition text;
  v_before constant text := $a$case when a.plan='solo' or a.change_target='solo' then 1$a$;
  v_after constant text := $a$case when not public.hone_subscription_decides(a.studio_id) then (select g.practitioner_limit
      from public.hone_studio_agreements g where g.studio_id=a.studio_id and g.state='accepted')
      when a.plan='solo' or a.change_target='solo' then 1$a$;
begin
  select pg_get_functiondef(p.oid) into v_definition from pg_catalog.pg_proc p
   where p.oid = to_regprocedure('public.hone_team_seat_counts(uuid)') and p.prosecdef;
  if v_definition is null or length(v_definition) - length(replace(v_definition, v_before, '')) <> length(v_before) then
    raise exception '0600: hone_team_seat_counts differs from the reviewed implementation' using errcode = '23514';
  end if;
  execute replace(v_definition, v_before, v_after);
end;
$migration$;

revoke all on function public.require_agreement_with_owner_invitation(), public.enforce_agreement_seats()
  from public, anon, authenticated, service_role;

commit;
