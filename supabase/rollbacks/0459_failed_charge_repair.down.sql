-- DOWN for 0459. EMERGENCY ONLY.
--
-- Restores 0438's guard exactly (failed -> succeeded refused for every role again) and removes the repair command and the audit table.
-- It REFUSES while any repair is recorded: dropping payment_charge_repairs would destroy the only record of who recorded a failed charge as paid,
-- on what Stripe evidence. If a repair exists, keep 0459 and fix forward.

begin;

set local lock_timeout = '5s';

do $guard$
begin
  if pg_catalog.to_regclass('public.payment_charge_repairs') is null
     or pg_catalog.to_regprocedure('public.repair_failed_charge_as_paid(uuid, uuid, text, jsonb)') is null then
    raise exception '0459 down refuses to run: 0459 is not in place';
  end if;
  if exists (select 1 from public.payment_charge_repairs) then
    raise exception '0459 down refuses to run: a repair is recorded; the audit rows must not be destroyed';
  end if;
end
$guard$;

create or replace function public.payment_charge_attempts_status_transition_guard() returns trigger
language plpgsql security invoker set search_path = pg_catalog, pg_temp
as $$
begin
  if new.status is distinct from old.status
     and not ((old.status = 'ready' and new.status in ('pending_stripe', 'succeeded', 'failed', 'cancelled', 'blocked'))
           or (old.status = 'pending_stripe' and new.status in ('succeeded', 'failed'))) then
    raise exception 'payment_charge_attempts: status cannot move from % to %', old.status, new.status
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
revoke all privileges on function public.payment_charge_attempts_status_transition_guard() from public, anon, authenticated, service_role;

drop function public.repair_failed_charge_as_paid(uuid, uuid, text, jsonb);
drop table public.payment_charge_repairs;
drop function public.payment_charge_repairs_append_only();

do $after$
begin
  if pg_catalog.to_regclass('public.payment_charge_repairs') is not null
     or pg_catalog.to_regprocedure('public.repair_failed_charge_as_paid(uuid, uuid, text, jsonb)') is not null then
    raise exception '0459 down refuses to commit: an object 0459 created is still present';
  end if;
  if (select p.prosecdef from pg_catalog.pg_proc p where p.oid = 'public.payment_charge_attempts_status_transition_guard()'::regprocedure) then
    raise exception '0459 down refuses to commit: the guard is still security definer';
  end if;
end
$after$;

commit;
