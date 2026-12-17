-- ORDER: apply this BEFORE the application change ships
-- 0527. Removing a practitioner never silently orphans their future appointments (PD-P22-01).
-- set_practitioner_active_locked (0150) deactivated a practitioner who still had future confirmed
-- appointments: they stayed on someone who can no longer sign in or be booked. Deactivation is now
-- refused with 'has_future_appointments' until each one is reassigned or cancelled. The check runs
-- after lock_studio_and_assert_owner takes the studio row lock, the lock every booking and move
-- command takes first, so a booking cannot slip in between the check and the update. Reactivation
-- and history (past, completed, cancelled appointments) are unchanged. Signature, return type and
-- grants are exactly 0150's.
begin;
set local lock_timeout = '5s';

create or replace function public.set_practitioner_active_locked(
  p_studio_id              uuid,
  p_actor_practitioner_id  uuid,
  p_target_practitioner_id uuid,
  p_active                 boolean
) returns text
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_gate       text;
  v_target_role text;
begin
  v_gate := public.lock_studio_and_assert_owner(p_studio_id, p_actor_practitioner_id);
  if v_gate <> 'ok' then return v_gate; end if;

  select pr.role into v_target_role
    from public.practitioners pr
   where pr.id = p_target_practitioner_id and pr.studio_id = p_studio_id
   for update;
  if v_target_role is null then
    return 'invalid_practitioner';
  end if;
  if v_target_role = 'owner' then
    return 'cannot_modify_owner';
  end if;
  if p_target_practitioner_id = p_actor_practitioner_id then
    return 'cannot_modify_owner';
  end if;

  if not coalesce(p_active, false) and exists (
    select 1 from public.appointments a
     where a.studio_id = p_studio_id
       and a.practitioner_id = p_target_practitioner_id
       and a.status = 'confirmed'
       and a.starts_at > now()
  ) then
    return 'has_future_appointments';
  end if;

  update public.practitioners
     set active = coalesce(p_active, false)
   where id = p_target_practitioner_id and studio_id = p_studio_id;
  return 'ok';
end;
$$;

revoke execute on function public.set_practitioner_active_locked(uuid, uuid, uuid, boolean) from public;
revoke execute on function public.set_practitioner_active_locked(uuid, uuid, uuid, boolean) from anon;
revoke execute on function public.set_practitioner_active_locked(uuid, uuid, uuid, boolean) from authenticated;
grant execute on function public.set_practitioner_active_locked(uuid, uuid, uuid, boolean) to service_role;

commit;
