-- Reverts 0415: drops the handover and Ready for checkout commands and tables, and restores 0175's
-- mark_appointment_complete (any active member may complete). DROPPING THE TABLES DISCARDS the handover log
-- and the Ready for checkout marks; export them first if they must be kept. Reassignments already made stay
-- on the appointments (and in appointment_audit). Notifications already written stay in the notification
-- centre. Deploy the pre-0415 app with it.
begin;
set local lock_timeout = '5s';

drop trigger if exists appointment_checkout_ready_clear_on_reopen_trg on public.appointments;
drop function if exists public.appointment_checkout_ready_clear_on_reopen();
drop function if exists public.hand_over_appointment(uuid, uuid, uuid, uuid, uuid);
drop function if exists public.mark_appointment_ready_for_checkout(uuid, uuid);
drop table if exists public.appointment_handovers;
drop table if exists public.appointment_checkout_ready;

create or replace function public.mark_appointment_complete(
  p_appointment_id  uuid,
  p_studio_id       uuid,
  p_practitioner_id uuid
) returns void
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_status text;
  v_starts_at timestamptz;
begin
  if not exists (
    select 1 from public.practitioners p
     where p.id = p_practitioner_id and p.studio_id = p_studio_id and p.active = true
  ) then
    raise exception 'practitioner is not an active member of this studio'
      using errcode = '42501';
  end if;

  select a.status, a.starts_at into v_status, v_starts_at
  from public.appointments a
  where a.id = p_appointment_id and a.studio_id = p_studio_id
  for update;
  if not found then
    raise exception 'appointment not found' using errcode = 'P0002';
  end if;
  if v_status <> 'confirmed' then
    raise exception 'appointment is not confirmed (current: %)', v_status using errcode = 'P0002';
  end if;
  if v_starts_at > now() then
    raise exception 'appointment has not started yet' using errcode = 'P0002';
  end if;

  update public.appointments a
     set status = 'completed', updated_at = now()
   where a.id = p_appointment_id and a.studio_id = p_studio_id;

  insert into public.appointment_audit (
    appointment_id, actor_type, actor_id, action, details
  ) values (
    p_appointment_id, 'practitioner', p_practitioner_id, 'marked_complete',
    jsonb_build_object('marked_at', now())
  );
end;
$$;

revoke execute on function public.mark_appointment_complete(uuid, uuid, uuid) from public;
revoke execute on function public.mark_appointment_complete(uuid, uuid, uuid) from anon;
revoke execute on function public.mark_appointment_complete(uuid, uuid, uuid) from authenticated;
grant execute on function public.mark_appointment_complete(uuid, uuid, uuid) to service_role;

commit;
