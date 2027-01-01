-- ORDER: apply this BEFORE the application change ships
-- 0753: a practitioner may change their own working hours and dates. Owners keep what they can do today.
-- The four commands are the 0150 bodies. Only the first check differs: an active owner may write any scope, and an active
-- practitioner only the scope that is their own id. Deleting a date by its row id stays with the owner.
-- Lock order is unchanged: the studios row, then the capacity lock. No table, policy, row or visit changes.
begin;
set local lock_timeout = '5s';

create function public.lock_studio_and_assert_schedule_editor(
  p_studio_id             uuid,
  p_actor_practitioner_id uuid,
  p_scope_practitioner_id uuid
) returns text
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_gate text := public.lock_studio_and_assert_owner(p_studio_id, p_actor_practitioner_id);
begin
  if v_gate = 'not_authorized'
     and p_scope_practitioner_id = p_actor_practitioner_id
     and exists (
       select 1 from public.practitioners pr
        where pr.id = p_actor_practitioner_id and pr.studio_id = p_studio_id
          and pr.active = true and pr.role = 'practitioner'
     ) then
    return 'ok';
  end if;
  return v_gate;
end;
$$;

create or replace function public.upsert_availability_day_locked(
  p_studio_id             uuid,
  p_actor_practitioner_id uuid,
  p_scope_practitioner_id uuid,
  p_day_of_week           integer,
  p_is_open               boolean,
  p_open_time             time,
  p_close_time            time
) returns text
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare v_gate text;
begin
  v_gate := public.lock_studio_and_assert_schedule_editor(p_studio_id, p_actor_practitioner_id, p_scope_practitioner_id);
  if v_gate <> 'ok' then return v_gate; end if;
  v_gate := public.validate_schedule_scope(p_studio_id, p_scope_practitioner_id);
  if v_gate <> 'ok' then return v_gate; end if;
  if p_day_of_week is null or p_day_of_week < 0 or p_day_of_week > 6 then
    return 'invalid_day';
  end if;

  insert into public.studio_availability_default
    (id, studio_id, practitioner_id, day_of_week, is_open, open_time, close_time)
  values (
    gen_random_uuid(), p_studio_id, p_scope_practitioner_id, p_day_of_week,
    coalesce(p_is_open, false),
    case when p_is_open then p_open_time else null end,
    case when p_is_open then p_close_time else null end
  )
  on conflict on constraint studio_availability_default_scope_key
  do update set is_open = excluded.is_open, open_time = excluded.open_time, close_time = excluded.close_time;
  return 'ok';
end;
$$;

create or replace function public.delete_availability_day_locked(
  p_studio_id             uuid,
  p_actor_practitioner_id uuid,
  p_scope_practitioner_id uuid,
  p_day_of_week           integer
) returns text
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare v_gate text;
begin
  v_gate := public.lock_studio_and_assert_schedule_editor(p_studio_id, p_actor_practitioner_id, p_scope_practitioner_id);
  if v_gate <> 'ok' then return v_gate; end if;
  if p_scope_practitioner_id is null then
    return 'invalid_practitioner';
  end if;
  v_gate := public.validate_schedule_scope(p_studio_id, p_scope_practitioner_id);
  if v_gate <> 'ok' then return v_gate; end if;
  if p_day_of_week is not null and (p_day_of_week < 0 or p_day_of_week > 6) then
    return 'invalid_day';
  end if;

  delete from public.studio_availability_default d
   where d.studio_id = p_studio_id
     and d.practitioner_id = p_scope_practitioner_id
     and (p_day_of_week is null or d.day_of_week = p_day_of_week);
  return 'ok';
end;
$$;

create or replace function public.upsert_availability_override_locked(
  p_studio_id             uuid,
  p_actor_practitioner_id uuid,
  p_scope_practitioner_id uuid,
  p_effective_date        date,
  p_is_open               boolean,
  p_open_time             time,
  p_close_time            time,
  p_note                  text
) returns text
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare v_gate text;
begin
  v_gate := public.lock_studio_and_assert_schedule_editor(p_studio_id, p_actor_practitioner_id, p_scope_practitioner_id);
  if v_gate <> 'ok' then return v_gate; end if;
  v_gate := public.validate_schedule_scope(p_studio_id, p_scope_practitioner_id);
  if v_gate <> 'ok' then return v_gate; end if;
  if p_effective_date is null then
    return 'invalid_date';
  end if;

  insert into public.studio_availability_overrides
    (id, studio_id, practitioner_id, effective_date, is_open, open_time, close_time, note)
  values (
    gen_random_uuid(), p_studio_id, p_scope_practitioner_id, p_effective_date,
    coalesce(p_is_open, false),
    case when p_is_open then p_open_time else null end,
    case when p_is_open then p_close_time else null end,
    p_note
  )
  on conflict on constraint studio_availability_overrides_scope_key
  do update set is_open = excluded.is_open, open_time = excluded.open_time,
                close_time = excluded.close_time, note = excluded.note;
  return 'ok';
end;
$$;

create or replace function public.delete_availability_override_locked(
  p_studio_id             uuid,
  p_actor_practitioner_id uuid,
  p_id                    uuid,
  p_scope_practitioner_id uuid,
  p_effective_date        date
) returns text
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare v_gate text;
begin
  v_gate := public.lock_studio_and_assert_schedule_editor(p_studio_id, p_actor_practitioner_id, case when p_id is null then p_scope_practitioner_id end);
  if v_gate <> 'ok' then return v_gate; end if;

  if p_id is not null then
    delete from public.studio_availability_overrides o
     where o.id = p_id and o.studio_id = p_studio_id;
  elsif p_effective_date is not null then
    delete from public.studio_availability_overrides o
     where o.studio_id = p_studio_id
       and o.practitioner_id is not distinct from p_scope_practitioner_id
       and o.effective_date = p_effective_date;
  else
    return 'invalid_request';
  end if;
  return 'ok';
end;
$$;

-- The server calls these with the signed-in person's own id. No browser role may.
revoke execute on function public.lock_studio_and_assert_schedule_editor(uuid, uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.lock_studio_and_assert_schedule_editor(uuid, uuid, uuid) to service_role;
revoke execute on function public.upsert_availability_day_locked(uuid, uuid, uuid, integer, boolean, time, time) from public, anon, authenticated, service_role;
grant execute on function public.upsert_availability_day_locked(uuid, uuid, uuid, integer, boolean, time, time) to service_role;
revoke execute on function public.delete_availability_day_locked(uuid, uuid, uuid, integer) from public, anon, authenticated, service_role;
grant execute on function public.delete_availability_day_locked(uuid, uuid, uuid, integer) to service_role;
revoke execute on function public.upsert_availability_override_locked(uuid, uuid, uuid, date, boolean, time, time, text) from public, anon, authenticated, service_role;
grant execute on function public.upsert_availability_override_locked(uuid, uuid, uuid, date, boolean, time, time, text) to service_role;
revoke execute on function public.delete_availability_override_locked(uuid, uuid, uuid, uuid, date) from public, anon, authenticated, service_role;
grant execute on function public.delete_availability_override_locked(uuid, uuid, uuid, uuid, date) to service_role;

commit;
