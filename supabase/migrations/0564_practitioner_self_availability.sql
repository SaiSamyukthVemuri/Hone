-- 0564 — HON-48 slice 1a: a practitioner may edit THEIR OWN availability.
-- (Rebuilt from the never-applied 0414 of #1975 on current main; no target function changed since.)
-- ORDER: apply this BEFORE the application change ships
--
-- Until now every availability writer was owner-only, at two layers:
--   * the server actions (app/(app)/settings/availability/actions.ts) refused a
--     non-owner, and
--   * the locked commands (0149, 0150) called lock_studio_and_assert_owner, and
--     the recurring-break commands (0137, 0138) trusted the server entirely.
--
-- This migration adds ONE editor rule and routes every availability writer
-- through it:
--
--   an active OWNER may write any scope in their studio (studio-wide or any
--   active practitioner), exactly as before;
--   an active PRACTITIONER may write ONLY their own practitioner scope
--   (scope = actor). A studio-wide (NULL) scope stays owner-only.
--
-- Anything else returns 'not_authorized' (or raises 42501 from the break
-- wrappers, whose underlying commands signal by exception). The rule is the
-- same one the server actions apply, so a direct server-action call and a
-- direct service-role RPC call are refused for the same cases.
--
-- WHAT CHANGES
--   * schedule_editor_allowed(studio, actor, scope) — the pure rule.
--   * lock_studio_and_assert_schedule_editor(studio, actor, scope) — 0150's lock
--     order (studios row FOR UPDATE -> capacity advisory lock), then the rule.
--   * upsert_availability_day_locked, delete_availability_day_locked,
--     upsert_availability_override_locked — same signatures and bodies as 0150,
--     with the owner preamble replaced by the editor preamble.
--   * delete_availability_override_locked — same, and the by-id path now reads
--     the row's OWN practitioner_id (under the lock) and authorizes against it,
--     so a practitioner cannot delete a studio-wide or colleague override by id.
--   * save_weekly_availability_as — an actor-gated front door for 0149's
--     save_weekly_availability (which takes no actor). 0149 is unchanged.
--   * create/update/delete_recurring_break_rule_as — actor-gated front doors for
--     the 0137/0138 commands, which are unchanged. Update and delete authorize
--     against the rule's EXISTING practitioner_id, read under the lock, as well
--     as the submitted scope: a tampered form cannot pair a colleague's rule id
--     with the caller's own scope.
--
-- WHAT DOES NOT CHANGE
--   * lock_studio_and_assert_owner keeps its owner-only meaning for its other
--     callers (eligibility, practitioner deactivation).
--   * Table RLS stays owner-only for writes (0135). Practitioners never write
--     these tables from the browser; the server writes through these commands.
--   * Scoped writes still require capacity ON and an active same-studio target
--     (validate_schedule_scope, 0150).
--   * No appointment is read, moved or cancelled here. Conflicts with existing
--     bookings are reported by the application after a save.
--
-- GRANTS: every new function is SECURITY DEFINER and service_role-only:
-- EXECUTE is revoked from public, anon and authenticated by name and granted to
-- service_role. Redefined functions keep 0150's grants (create or replace does
-- not reset them) and are re-asserted below.
--
-- Additive in behaviour for owners. NOT hosted-applied. Down file:
-- supabase/rollbacks/0564_practitioner_self_availability.down.sql

begin;
set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- The rule. Pure: takes no lock. 'ok' | 'not_authorized'.
-- ---------------------------------------------------------------------------
create or replace function public.schedule_editor_allowed(
  p_studio_id             uuid,
  p_actor_practitioner_id uuid,
  p_scope_practitioner_id uuid
) returns text
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_role text;
begin
  select pr.role into v_role
    from public.practitioners pr
   where pr.id = p_actor_practitioner_id
     and pr.studio_id = p_studio_id
     and pr.active = true;
  if v_role = 'owner' then
    return 'ok';
  end if;
  if v_role = 'practitioner'
     and p_scope_practitioner_id is not null
     and p_scope_practitioner_id = p_actor_practitioner_id then
    return 'ok';
  end if;
  return 'not_authorized';
end;
$$;

-- ---------------------------------------------------------------------------
-- The preamble: 0150's lock order, then the rule.
-- 'ok' | 'studio_not_found' | 'not_authorized'.
-- ---------------------------------------------------------------------------
create or replace function public.lock_studio_and_assert_schedule_editor(
  p_studio_id             uuid,
  p_actor_practitioner_id uuid,
  p_scope_practitioner_id uuid
) returns text
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  perform 1 from public.studios s where s.id = p_studio_id for update;
  if not found then
    return 'studio_not_found';
  end if;
  perform public.acquire_studio_capacity_lock(p_studio_id);
  return public.schedule_editor_allowed(p_studio_id, p_actor_practitioner_id, p_scope_practitioner_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- Weekly hours, one weekday. 0150 body; editor preamble.
-- ---------------------------------------------------------------------------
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

-- Reset one (or every, with a NULL weekday) practitioner weekday row.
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

-- ---------------------------------------------------------------------------
-- Date overrides (a day off is a closed override; a one-off change is an open
-- override with different hours).
-- ---------------------------------------------------------------------------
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

-- By id: authorize against the ROW's own scope, read after the lock is held.
-- By (scope, date): authorize against the submitted scope.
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
declare
  v_gate  text;
  v_scope uuid;
begin
  perform 1 from public.studios s where s.id = p_studio_id for update;
  if not found then
    return 'studio_not_found';
  end if;
  perform public.acquire_studio_capacity_lock(p_studio_id);

  if p_id is not null then
    select o.practitioner_id into v_scope
      from public.studio_availability_overrides o
     where o.id = p_id and o.studio_id = p_studio_id;
    v_gate := public.schedule_editor_allowed(p_studio_id, p_actor_practitioner_id, v_scope);
    if v_gate <> 'ok' then return v_gate; end if;
    delete from public.studio_availability_overrides o
     where o.id = p_id and o.studio_id = p_studio_id;
  elsif p_effective_date is not null then
    v_gate := public.schedule_editor_allowed(p_studio_id, p_actor_practitioner_id, p_scope_practitioner_id);
    if v_gate <> 'ok' then return v_gate; end if;
    delete from public.studio_availability_overrides o
     where o.studio_id = p_studio_id
       and o.practitioner_id is not distinct from p_scope_practitioner_id
       and o.effective_date = p_effective_date;
  else
    v_gate := public.schedule_editor_allowed(p_studio_id, p_actor_practitioner_id, p_scope_practitioner_id);
    if v_gate <> 'ok' then return v_gate; end if;
    return 'invalid_request';
  end if;
  return 'ok';
end;
$$;

-- ---------------------------------------------------------------------------
-- Full week: an actor-gated front door for 0149 (which takes no actor).
-- ---------------------------------------------------------------------------
create or replace function public.save_weekly_availability_as(
  p_studio_id             uuid,
  p_actor_practitioner_id uuid,
  p_scope_practitioner_id uuid,
  p_days                  jsonb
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
  return public.save_weekly_availability(p_studio_id, p_scope_practitioner_id, p_days);
end;
$$;

-- ---------------------------------------------------------------------------
-- Recurring breaks: actor-gated front doors for 0137/0138. The underlying
-- commands signal failure by exception, so these do too (42501).
-- ---------------------------------------------------------------------------
create or replace function public.create_recurring_break_rule_as(
  p_studio_id             uuid,
  p_actor_practitioner_id uuid,
  p_label                 text,
  p_days_of_week          integer[],
  p_start_local_time      time,
  p_end_local_time        time,
  p_active                boolean,
  p_horizon_end           date,
  p_practitioner_id       uuid default null
) returns uuid
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare v_gate text;
begin
  v_gate := public.lock_studio_and_assert_schedule_editor(p_studio_id, p_actor_practitioner_id, p_practitioner_id);
  if v_gate <> 'ok' then
    raise exception 'schedule_editor_%', v_gate using errcode = '42501';
  end if;
  return public.create_recurring_break_rule_and_materialize(
    p_studio_id, p_label, p_days_of_week, p_start_local_time, p_end_local_time,
    p_active, p_actor_practitioner_id, p_horizon_end, p_practitioner_id
  );
end;
$$;

create or replace function public.update_recurring_break_rule_as(
  p_rule_id               uuid,
  p_studio_id             uuid,
  p_actor_practitioner_id uuid,
  p_label                 text,
  p_days_of_week          integer[],
  p_start_local_time      time,
  p_end_local_time        time,
  p_active                boolean,
  p_horizon_end           date,
  p_practitioner_id       uuid default null
) returns void
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_gate     text;
  v_existing uuid;
begin
  -- Submitted scope first (this also takes the lock order).
  v_gate := public.lock_studio_and_assert_schedule_editor(p_studio_id, p_actor_practitioner_id, p_practitioner_id);
  if v_gate <> 'ok' then
    raise exception 'schedule_editor_%', v_gate using errcode = '42501';
  end if;
  -- Then the rule's EXISTING scope, read under the lock every rule writer takes.
  select r.practitioner_id into v_existing
    from public.studio_recurring_break_rules r
   where r.id = p_rule_id and r.studio_id = p_studio_id;
  if not found then
    raise exception 'recurring_break_rule_not_found' using errcode = 'P0002';
  end if;
  v_gate := public.schedule_editor_allowed(p_studio_id, p_actor_practitioner_id, v_existing);
  if v_gate <> 'ok' then
    raise exception 'schedule_editor_%', v_gate using errcode = '42501';
  end if;
  perform public.update_recurring_break_rule_and_rematerialize(
    p_rule_id, p_studio_id, p_label, p_days_of_week, p_start_local_time,
    p_end_local_time, p_active, p_horizon_end, p_practitioner_id
  );
end;
$$;

create or replace function public.delete_recurring_break_rule_as(
  p_rule_id               uuid,
  p_studio_id             uuid,
  p_actor_practitioner_id uuid
) returns void
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_gate     text;
  v_existing uuid;
begin
  perform 1 from public.studios s where s.id = p_studio_id for update;
  if not found then
    raise exception 'schedule_editor_studio_not_found' using errcode = '42501';
  end if;
  perform public.acquire_studio_capacity_lock(p_studio_id);
  select r.practitioner_id into v_existing
    from public.studio_recurring_break_rules r
   where r.id = p_rule_id and r.studio_id = p_studio_id;
  if not found then
    -- Nothing to delete; still refuse a caller who could not delete anything.
    v_gate := public.schedule_editor_allowed(p_studio_id, p_actor_practitioner_id, null);
    if v_gate <> 'ok' then
      raise exception 'schedule_editor_%', v_gate using errcode = '42501';
    end if;
    return;
  end if;
  v_gate := public.schedule_editor_allowed(p_studio_id, p_actor_practitioner_id, v_existing);
  if v_gate <> 'ok' then
    raise exception 'schedule_editor_%', v_gate using errcode = '42501';
  end if;
  perform public.delete_recurring_break_rule(p_rule_id, p_studio_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- Service_role only.
-- ---------------------------------------------------------------------------
do $$
declare fn text;
begin
  for fn in
    select unnest(array[
      'public.schedule_editor_allowed(uuid, uuid, uuid)',
      'public.lock_studio_and_assert_schedule_editor(uuid, uuid, uuid)',
      'public.upsert_availability_day_locked(uuid, uuid, uuid, integer, boolean, time, time)',
      'public.delete_availability_day_locked(uuid, uuid, uuid, integer)',
      'public.upsert_availability_override_locked(uuid, uuid, uuid, date, boolean, time, time, text)',
      'public.delete_availability_override_locked(uuid, uuid, uuid, uuid, date)',
      'public.save_weekly_availability_as(uuid, uuid, uuid, jsonb)',
      'public.create_recurring_break_rule_as(uuid, uuid, text, integer[], time, time, boolean, date, uuid)',
      'public.update_recurring_break_rule_as(uuid, uuid, uuid, text, integer[], time, time, boolean, date, uuid)',
      'public.delete_recurring_break_rule_as(uuid, uuid, uuid)'
    ])
  loop
    execute format('revoke execute on function %s from public', fn);
    execute format('revoke execute on function %s from anon', fn);
    execute format('revoke execute on function %s from authenticated', fn);
    execute format('grant execute on function %s to service_role', fn);
  end loop;
end $$;

commit;
