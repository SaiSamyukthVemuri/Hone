-- ORDER: apply this BEFORE the application change ships
begin;
set local lock_timeout = '5s';

-- Security: the original command's session, client, active practitioner and
-- machine gate runs before touching a receipt, including on a replay.
create function public.record_treatment_setup_group_once(
  p_block_id uuid, p_studio_machine_id uuid, p_mode_key text,
  p_group_key text, p_channels smallint[], p_readings jsonb,
  p_session_id uuid, p_client_id uuid, p_new_group_ref text, p_request uuid
) returns integer language plpgsql volatile security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '5s'
as $$
declare
  scope record;
  written integer;
begin
  if (btrim(coalesce(p_group_key, '')) <> '') = (btrim(coalesce(p_new_group_ref, '')) <> '') then
    raise exception 'Name either the existing settings group to revise or a new group, and not both.'
      using errcode = '23514';
  end if;
  select * into strict scope from public.assert_setup_scope(
    p_block_id, p_studio_machine_id, p_session_id, p_client_id);
  if p_request is null or jsonb_typeof(p_readings) is distinct from 'array' then
    raise exception 'Invalid reading request' using errcode = '22023';
  end if;
  if not action_replay_internal.reserve(
    scope.o_studio, scope.o_practitioner, 'single_setup_group', p_request,
    jsonb_build_array(p_block_id, p_studio_machine_id, p_mode_key, p_group_key,
      p_channels, p_readings, p_session_id, p_client_id, p_new_group_ref)
  ) then return jsonb_array_length(p_readings); end if;

  written := public.record_treatment_setup_group(
    p_block_id, p_studio_machine_id, p_mode_key, p_group_key, p_channels,
    p_readings, p_session_id, p_client_id, p_new_group_ref);
  if written is distinct from jsonb_array_length(p_readings) then
    raise exception 'Incomplete reading save';
  end if;
  return written;
end;
$$;
revoke all on function public.record_treatment_setup_group_once(uuid,uuid,text,text,smallint[],jsonb,uuid,uuid,text,uuid)
  from public, anon, service_role;
grant execute on function public.record_treatment_setup_group_once(uuid,uuid,text,text,smallint[],jsonb,uuid,uuid,text,uuid)
  to authenticated;
commit;
