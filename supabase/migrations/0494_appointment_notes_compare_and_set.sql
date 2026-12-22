-- ORDER: apply this BEFORE the application change ships
-- QA-P18-01: Reject outdated appointment-note edits in the existing command lock.
-- The old four-argument RPC remains service-only for the running predecessor app.
-- The replacement app always supplies the exact saved value, including NULL.

begin;
set local lock_timeout = '5s';

do $$
begin
  if (select md5(prosrc) from pg_proc where oid = to_regprocedure('public.set_appointment_notes(uuid,uuid,uuid,text)'))
     is distinct from '0b339286efcec305ce9fdeac99b42cd1' then
    raise exception 'Unexpected function body for public.set_appointment_notes(uuid,uuid,uuid,text)';
  end if;
end;
$$;

create function public.set_appointment_notes_if_current(
  p_appointment_id uuid,
  p_studio_id      uuid,
  p_actor_user_id  uuid,
  p_notes          text,
  p_expected_notes text
)
returns text
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_appt public.appointments;
begin
  if not exists (
    select 1 from public.appointment_actor_role(p_studio_id, p_actor_user_id)
  ) then
    return 'not_a_member';
  end if;

  v_appt := public.lock_appointment_for_command(p_appointment_id, p_studio_id);
  if v_appt.id is null then
    return 'appointment_not_found';
  end if;
  if v_appt.notes is distinct from p_expected_notes then
    return 'notes_changed';
  end if;

  -- This transaction holds the canonical locks through the governed write.
  -- The existing command rechecks membership and owns normalization and audit.
  return public.set_appointment_notes(p_appointment_id, p_studio_id, p_actor_user_id, p_notes);
end;
$$;

comment on function public.set_appointment_notes_if_current(uuid,uuid,uuid,text,text) is
  'Service-only appointment note correction. The current text must match the exact expected text, including NULL. A conflict writes neither the appointment nor audit.';

revoke all on function public.set_appointment_notes_if_current(uuid,uuid,uuid,text,text) from public, anon, authenticated;
grant execute on function public.set_appointment_notes_if_current(uuid,uuid,uuid,text,text) to service_role;

commit;
