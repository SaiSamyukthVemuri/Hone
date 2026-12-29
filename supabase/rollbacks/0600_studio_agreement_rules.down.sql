-- Way back for 0600. The triggers go, the subscription lock gets its 0526 body back and the seat count its 0481 body; no row
-- changes.
begin;
set local lock_timeout = '5s';
drop trigger hone_owner_invitation_agreement on public.pending_invitations;
drop trigger hone_agreement_seat_invitation_insert on public.pending_invitations;
drop trigger hone_agreement_seat_invitation_update on public.pending_invitations;
drop trigger hone_agreement_seat_member_insert on public.practitioners;
drop trigger hone_agreement_seat_member_update on public.practitioners;
drop function public.require_agreement_with_owner_invitation();
drop function public.enforce_agreement_seats();
create or replace function public.check_hone_new_work_allowed() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  lock_at timestamptz;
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
  if lock_at is null or now() < lock_at then return new; end if;
  -- A session for an appointment that existed before the lock is allowed. Entries, laser rows
  -- and blocks have no trigger at all: they belong to a session that already passed this gate.
  if tg_table_name = 'sessions' then
    if new.appointment_id is not null and exists (
      select 1 from public.appointments ap where ap.id=new.appointment_id and ap.created_at < lock_at) then
      return new;
    end if;
  end if;
  raise exception using message = case when exists (select 1 from public.hone_signup_attempts
    where studio_id=new.studio_id and canceled_at is not null) then 'subscription_canceled'
    else 'subscription_payment_required' end;
end $$;
do $migration$
declare
  v_definition text;
  v_after constant text := $a$case when a.plan='solo' or a.change_target='solo' then 1$a$;
  v_before constant text := $a$case when not public.hone_subscription_decides(a.studio_id) then (select g.practitioner_limit
      from public.hone_studio_agreements g where g.studio_id=a.studio_id and g.state='accepted')
      when a.plan='solo' or a.change_target='solo' then 1$a$;
begin
  select pg_get_functiondef(p.oid) into v_definition from pg_catalog.pg_proc p
   where p.oid = to_regprocedure('public.hone_team_seat_counts(uuid)') and p.prosecdef;
  if v_definition is null or length(v_definition) - length(replace(v_definition, v_before, '')) <> length(v_before) then
    raise exception '0600 rollback: hone_team_seat_counts differs from the reviewed implementation' using errcode = '23514';
  end if;
  execute replace(v_definition, v_before, v_after);
end;
$migration$;
commit;
