-- Rollback for 0743. Refuses, deleting nothing, while
--   * a timed block overlaps a recurring break copy on the same resource (the previous exclusion constraint
--     cannot hold then), or
--   * a break that has not ended has a copy that is trimmed or missing (the previous writers would fail on it, or
--     leave its time open), or
--   * an ended break has one and something the previous rebuild copies again is still in its way: a visit still
--     confirmed (not completed, cancelled or no-show), a block, a closure or another break. That rebuild runs on
--     the next practitioner or calendar change and would fail. A completed visit is not copied again, so it does not count.
-- Otherwise it restores the previous constraint and the eight previous function bodies; rematerialize gets the body
-- 0743 recorded as live before it (0384, or 0137 where 0384 was not applied). The application needs
-- no rollback: the cron falls back to materialize_recurring_break_rule.
begin;
set local lock_timeout = '5s';

do $$
begin
  if exists (
    select 1
    from public.studio_calendar_reservations t
    join public.studio_calendar_reservations b
      on b.resource_key = t.resource_key
     and b.source_kind = 'recurring_break_occurrence'
     and tstzrange(b.starts_at, b.ends_at, '[)') && tstzrange(t.starts_at, t.ends_at, '[)')
    where t.source_kind = 'timed_block'
  ) then
    raise exception '0743 rollback refused: a timed block overlaps a recurring break; resolve it first' using errcode = 'check_violation';
  end if;
  if exists (
    with occ as (
      select o.id, o.studio_id, o.practitioner_id, o.starts_at, o.ends_at,
             public.studio_capacity_enabled(o.studio_id) as cap_on
      from public.studio_recurring_break_occurrences o
    ),
    expected as (
      select occ.id, occ.starts_at, occ.ends_at, occ.practitioner_id as rk
        from occ where occ.practitioner_id is not null and occ.cap_on
      union all
      select occ.id, occ.starts_at, occ.ends_at, occ.studio_id
        from occ where occ.practitioner_id is null and not occ.cap_on
      union all
      select occ.id, occ.starts_at, occ.ends_at, pr.id
        from occ join public.practitioners pr on pr.studio_id = occ.studio_id
       where occ.practitioner_id is null and occ.cap_on
    ),
    short as materialized (
      select e.* from expected e
      where not exists (
        select 1 from public.studio_calendar_reservations r
        where r.source_kind = 'recurring_break_occurrence' and r.source_id = e.id and r.resource_key = e.rk
          and r.starts_at = e.starts_at and r.ends_at = e.ends_at
      )
    )
    select 1 from short s
    where s.ends_at > now()
       or exists (
         select 1 from public.studio_calendar_reservations r
         left join public.appointments a on r.source_kind = 'appointment' and a.id = r.source_id
         where r.resource_key = s.rk and r.source_id <> s.id
           and tstzrange(r.starts_at, r.ends_at, '[)') && tstzrange(s.starts_at, s.ends_at, '[)')
           and (r.source_kind <> 'appointment' or public.appointment_participates_in_capacity(a.status, a.blocked_ends_at))
       )
       or exists (
         select 1 from expected e
         where e.rk = s.rk and e.id <> s.id and e.starts_at < s.ends_at and e.ends_at > s.starts_at
       )
  ) then
    raise exception '0743 rollback refused: a recurring break copy is trimmed around a booking; resolve it first' using errcode = 'check_violation';
  end if;
end;
$$;

alter table public.studio_calendar_reservations drop constraint no_overlapping_calendar_reservations_per_resource;
alter table public.studio_calendar_reservations add constraint no_overlapping_calendar_reservations_per_resource
  exclude using gist (
    resource_key with =,
    tstzrange(starts_at, ends_at, '[)') with &&
  );

create or replace function public.materialize_recurring_break_rule(
  p_rule_id      uuid,
  p_horizon_end  date
) returns void
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_studio     uuid;
  v_rule       public.studio_recurring_break_rules%rowtype;
  v_studio_tz  text;
  v_iter       date;
  v_dow        integer;
  v_starts_at  timestamptz;
  v_ends_at    timestamptz;
begin
  select studio_id into v_studio from public.studio_recurring_break_rules where id = p_rule_id;
  if v_studio is null then
    return;
  end if;
  perform 1 from public.studios s where s.id = v_studio for no key update;
  perform public.acquire_studio_capacity_lock(v_studio);

  -- Re-read under a row lock AFTER the advisory lock: a concurrent update/delete
  -- committed before the lock is now visible.
  select * into v_rule from public.studio_recurring_break_rules
    where id = p_rule_id for update;
  if not found or not v_rule.active then
    return;
  end if;

  select coalesce(s.timezone, 'America/Toronto') into v_studio_tz
  from public.studios s where s.id = v_rule.studio_id;

  v_iter := (now() at time zone v_studio_tz)::date;
  while v_iter <= p_horizon_end loop
    v_dow := extract(dow from v_iter)::integer;
    if v_dow = any (v_rule.days_of_week) then
      v_starts_at := (v_iter::text || ' ' || v_rule.start_local_time::text)::timestamp at time zone v_studio_tz;
      v_ends_at   := (v_iter::text || ' ' || v_rule.end_local_time::text)::timestamp at time zone v_studio_tz;
      if v_ends_at > now() then
        insert into public.studio_recurring_break_occurrences
          (rule_id, studio_id, practitioner_id, occurrence_date, starts_at, ends_at)
        values
          (p_rule_id, v_rule.studio_id, v_rule.practitioner_id, v_iter, v_starts_at, v_ends_at)
        on conflict on constraint studio_recurring_break_occurrences_rule_date_unique
        do nothing;
      end if;
    end if;
    v_iter := v_iter + 1;
  end loop;
end;
$$;
revoke execute on function public.materialize_recurring_break_rule(uuid, date) from public;
revoke execute on function public.materialize_recurring_break_rule(uuid, date) from anon;
revoke execute on function public.materialize_recurring_break_rule(uuid, date) from authenticated;
grant execute on function public.materialize_recurring_break_rule(uuid, date) to service_role;

create or replace function public.find_recurring_break_conflict(
  p_studio_id       uuid,
  p_practitioner_id uuid,
  p_days_of_week    integer[],
  p_start_local     time,
  p_end_local       time,
  p_horizon_end     date,
  p_exclude_rule_id uuid default null
) returns table (
  source_kind  text,
  starts_at    timestamptz,
  ends_at      timestamptz,
  resource_key uuid
)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  with cfg as (
    select
      coalesce((select s.timezone from public.studios s where s.id = p_studio_id), 'America/Toronto') as tz,
      public.studio_capacity_enabled(p_studio_id) as cap_on
  ),
  occ as (
    select
      ((d::date || ' ' || p_start_local::text)::timestamp at time zone cfg.tz) as occ_start,
      ((d::date || ' ' || p_end_local::text)::timestamp   at time zone cfg.tz) as occ_end
    from cfg
    -- Explicit timestamp bounds so the generate_series overload is unambiguous.
    cross join generate_series(
      date_trunc('day', now() at time zone cfg.tz),
      p_horizon_end::timestamp,
      interval '1 day'
    ) d
    where (extract(dow from d)::int) = any (p_days_of_week)
      and ((d::date || ' ' || p_end_local::text)::timestamp at time zone cfg.tz) > now()
  ),
  candidates as (
    select distinct on (r.source_kind, r.source_id)
           r.source_kind, r.source_id, r.starts_at, r.ends_at, r.resource_key
    from occ
    join public.studio_calendar_reservations r
      on r.studio_id = p_studio_id
     and r.starts_at < occ.occ_end
     and r.ends_at   > occ.occ_start
    cross join cfg
    where (
      case
        when not cfg.cap_on then r.resource_key = p_studio_id
        when p_practitioner_id is not null then r.resource_key = p_practitioner_id
        else r.resource_key in (
          select pr.id from public.practitioners pr where pr.studio_id = p_studio_id
        )
      end
    )
    -- exclude every future occurrence reservation belonging to the edited rule
    and not (
      p_exclude_rule_id is not null
      and r.source_kind = 'recurring_break_occurrence'
      and r.source_id in (
        select o.id from public.studio_recurring_break_occurrences o
        where o.rule_id = p_exclude_rule_id
      )
    )
    order by r.source_kind, r.source_id, r.starts_at, r.resource_key
  )
  select source_kind, starts_at, ends_at, resource_key
  from candidates
  order by starts_at, source_kind, source_id
  limit 1;
$$;
revoke execute on function public.find_recurring_break_conflict(uuid, uuid, integer[], time, time, date, uuid) from public;
revoke execute on function public.find_recurring_break_conflict(uuid, uuid, integer[], time, time, date, uuid) from anon;
revoke execute on function public.find_recurring_break_conflict(uuid, uuid, integer[], time, time, date, uuid) from authenticated;
grant execute on function public.find_recurring_break_conflict(uuid, uuid, integer[], time, time, date, uuid) to service_role;

create or replace function public.sync_blockout_to_calendar_reservation()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_tz text;
  v_start timestamptz;
  v_end   timestamptz;
begin
  if tg_op = 'DELETE' then
    delete from public.studio_calendar_reservations
      where source_kind = 'full_day_blockout' and source_id = old.id;
    return null;
  end if;

  select coalesce(s.timezone, 'America/Toronto') into v_tz
  from public.studios s where s.id = new.studio_id;

  v_start := (new.starts_on::timestamp) at time zone v_tz;
  v_end   := ((new.ends_on + 1)::timestamp) at time zone v_tz;

  perform public.fanout_studio_wide_reservation(
    new.studio_id, 'full_day_blockout', new.id, v_start, v_end);
  return null;
end;
$$;

create or replace function public.sync_timed_block_to_calendar_reservation()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_op = 'DELETE' then
    delete from public.studio_calendar_reservations
      where source_kind = 'timed_block' and source_id = old.id;
    return null;
  end if;
  perform public.sync_scoped_calendar_reservation(
    new.studio_id, new.practitioner_id, 'timed_block', new.id, new.starts_at, new.ends_at);
  return null;
end;
$$;

create or replace function public.sync_recurring_break_occurrence_to_calendar_reservation()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_op = 'DELETE' then
    delete from public.studio_calendar_reservations
      where source_kind = 'recurring_break_occurrence' and source_id = old.id;
    return null;
  end if;
  perform public.sync_scoped_calendar_reservation(
    new.studio_id, new.practitioner_id, 'recurring_break_occurrence', new.id, new.starts_at, new.ends_at);
  return null;
end;
$$;

do $down$
declare
  v_before text := obj_description('public.write_break_reservations(uuid, uuid)'::regprocedure, 'pg_proc');
begin
  if v_before = 'rematerialize_studio_reservations before 0743: 11b009af1cd228c32fe64578081e6ae9' then
  execute $fn$
create or replace function public.rematerialize_studio_reservations(p_studio_id uuid)
returns void
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_enabled boolean := public.studio_capacity_enabled(p_studio_id);
  v_tz text;
  r record;
begin
  -- Serialize the full rebuild with scoped-source mutations, so a capacity flip
  -- (this runs inside the flag-flip trigger AND the retirement RPC) cannot race
  -- a concurrent block/occurrence write.
  perform public.acquire_studio_capacity_lock(p_studio_id);

  select coalesce(s.timezone, 'America/Toronto') into v_tz
  from public.studios s where s.id = p_studio_id;

  update public.appointments
    set capacity_enabled = v_enabled
    where studio_id = p_studio_id and capacity_enabled is distinct from v_enabled;

  delete from public.studio_calendar_reservations where studio_id = p_studio_id;

  insert into public.studio_calendar_reservations
    (studio_id, practitioner_id, resource_key, source_kind, source_id, starts_at, ends_at)
  select a.studio_id, a.practitioner_id,
         case when v_enabled then a.practitioner_id else a.studio_id end,
         'appointment', a.id, a.starts_at, a.ends_at
  from public.appointments a
  where a.studio_id = p_studio_id
    and public.appointment_participates_in_capacity(a.status, a.blocked_ends_at);

  for r in
    select id, practitioner_id, starts_at, ends_at
    from public.studio_timed_blocks where studio_id = p_studio_id
  loop
    perform public.sync_scoped_calendar_reservation(
      p_studio_id, r.practitioner_id, 'timed_block', r.id, r.starts_at, r.ends_at);
  end loop;
  for r in
    select id,
           (starts_on::timestamp) at time zone v_tz as s_at,
           ((ends_on + 1)::timestamp) at time zone v_tz as e_at
    from public.studio_blockouts where studio_id = p_studio_id
  loop
    perform public.sync_scoped_calendar_reservation(
      p_studio_id, null, 'full_day_blockout', r.id, r.s_at, r.e_at);
  end loop;
  for r in
    select id, practitioner_id, starts_at, ends_at
    from public.studio_recurring_break_occurrences where studio_id = p_studio_id
  loop
    perform public.sync_scoped_calendar_reservation(
      p_studio_id, r.practitioner_id, 'recurring_break_occurrence', r.id, r.starts_at, r.ends_at);
  end loop;
end;
$$$fn$;
  elsif v_before = 'rematerialize_studio_reservations before 0743: c7781f3d2a0d698072b42ee050b429d9' then
  execute $fn$
create or replace function public.rematerialize_studio_reservations(p_studio_id uuid)
returns void
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_enabled boolean := public.studio_capacity_enabled(p_studio_id);
  v_tz text;
  r record;
begin
  -- Serialize the full rebuild with scoped-source mutations, so a capacity flip
  -- (this runs inside the flag-flip trigger AND the retirement RPC) cannot race
  -- a concurrent block/occurrence write.
  perform public.acquire_studio_capacity_lock(p_studio_id);

  select coalesce(s.timezone, 'America/Toronto') into v_tz
  from public.studios s where s.id = p_studio_id;

  update public.appointments
    set capacity_enabled = v_enabled
    where studio_id = p_studio_id and capacity_enabled is distinct from v_enabled;

  delete from public.studio_calendar_reservations where studio_id = p_studio_id;

  insert into public.studio_calendar_reservations
    (studio_id, practitioner_id, resource_key, source_kind, source_id, starts_at, ends_at)
  select a.studio_id, a.practitioner_id,
         case when v_enabled then a.practitioner_id else a.studio_id end,
         'appointment', a.id, a.starts_at, a.blocked_ends_at
  from public.appointments a
  where a.studio_id = p_studio_id
    and public.appointment_participates_in_capacity(a.status, a.blocked_ends_at);

  for r in
    select id, practitioner_id, starts_at, ends_at
    from public.studio_timed_blocks where studio_id = p_studio_id
  loop
    perform public.sync_scoped_calendar_reservation(
      p_studio_id, r.practitioner_id, 'timed_block', r.id, r.starts_at, r.ends_at);
  end loop;
  for r in
    select id,
           (starts_on::timestamp) at time zone v_tz as s_at,
           ((ends_on + 1)::timestamp) at time zone v_tz as e_at
    from public.studio_blockouts where studio_id = p_studio_id
  loop
    perform public.sync_scoped_calendar_reservation(
      p_studio_id, null, 'full_day_blockout', r.id, r.s_at, r.e_at);
  end loop;
  for r in
    select id, practitioner_id, starts_at, ends_at
    from public.studio_recurring_break_occurrences where studio_id = p_studio_id
  loop
    perform public.sync_scoped_calendar_reservation(
      p_studio_id, r.practitioner_id, 'recurring_break_occurrence', r.id, r.starts_at, r.ends_at);
  end loop;
end;
$$$fn$;
  else
    raise exception '0743 rollback refused: the earlier rematerialize body is not recorded' using errcode = 'check_violation';
  end if;
end;
$down$;

create or replace function public.sync_appointment_to_calendar_reservation()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_rk uuid;
begin
  if tg_op = 'DELETE' then
    delete from public.studio_calendar_reservations
      where source_kind = 'appointment' and source_id = old.id;
    return null;
  end if;

  if new.status in ('confirmed', 'completed') then
    if public.studio_capacity_enabled(new.studio_id) then
      v_rk := new.practitioner_id;
    else
      v_rk := new.studio_id;
    end if;

    insert into public.studio_calendar_reservations
      (studio_id, practitioner_id, resource_key, source_kind, source_id, starts_at, ends_at)
    values
      (new.studio_id, new.practitioner_id, v_rk, 'appointment', new.id,
       new.starts_at, new.ends_at)   -- ACTUAL interval (0152): no buffer expansion.
    on conflict on constraint studio_calendar_reservations_source_unique
    do update set
      studio_id       = excluded.studio_id,
      practitioner_id = excluded.practitioner_id,
      starts_at       = excluded.starts_at,
      ends_at         = excluded.ends_at;

    delete from public.studio_calendar_reservations
      where source_kind = 'appointment' and source_id = new.id and resource_key <> v_rk;
  else
    delete from public.studio_calendar_reservations
      where source_kind = 'appointment' and source_id = new.id;
  end if;

  return null;
end;
$$;

create or replace function public.cancel_appointment_core(
  p_actor_kind     text,
  p_appointment_id uuid,
  p_studio_id      uuid,
  p_actor_id       uuid,
  p_reason         text
)
returns text
language plpgsql
security definer
set search_path to 'pg_catalog', 'pg_temp'
as $function$
declare
  v_role text;
  v_appt public.appointments%rowtype;
begin
  if p_actor_kind = 'practitioner' then
    select pr.role into v_role
      from public.practitioners pr
     where pr.id = p_actor_id
       and pr.studio_id = p_studio_id
       and pr.active = true;
    if not found then
      return 'not_authorized';
    end if;
  elsif p_actor_kind = 'receptionist' then
    perform 1
      from public.studio_receptionists sr
     where sr.id = p_actor_id and sr.studio_id = p_studio_id and sr.active
     for share;
    if not found then
      return 'not_authorized';
    end if;
    v_role := 'receptionist';
  else
    return 'not_authorized';
  end if;

  select * into v_appt
    from public.appointments a
   where a.id = p_appointment_id
     and a.studio_id = p_studio_id
   for update;
  if not found then
    return 'not_cancelable';
  end if;

  if v_appt.status = 'cancelled' then
    return 'already_cancelled';
  end if;

  if v_appt.status <> 'confirmed' then
    return 'not_cancelable';
  end if;

  -- Terminal-safe guard (0033): once an appointment has started, the outcomes
  -- are Mark Complete or Mark No-Show, never cancellation.
  if v_appt.starts_at <= now() then
    return 'not_cancelable';
  end if;

  update public.appointments
     set status              = 'cancelled',
         cancelled_at        = now(),
         cancelled_by        = v_role,
         cancelled_by_practitioner_id = case when p_actor_kind = 'practitioner' then p_actor_id end,
         cancelled_by_receptionist_id = case when p_actor_kind = 'receptionist' then p_actor_id end,
         cancellation_reason = p_reason,
         updated_at          = now()
   where id = p_appointment_id;

  insert into public.appointment_audit (
    appointment_id, actor_type, actor_id, action, details
  ) values (
    p_appointment_id, p_actor_kind, p_actor_id, 'cancelled',
    jsonb_build_object(
      'reason', coalesce(p_reason, ''),
      'role',   v_role,
      'source', case when p_actor_kind = 'receptionist'
                     then 'receptionist_action'
                     else 'practitioner_action' end
    )
  );

  return 'cancelled';
end;
$function$;
revoke execute on function public.cancel_appointment_core(text, uuid, uuid, uuid, text) from public;
revoke execute on function public.cancel_appointment_core(text, uuid, uuid, uuid, text) from anon;
revoke execute on function public.cancel_appointment_core(text, uuid, uuid, uuid, text) from authenticated;
revoke execute on function public.cancel_appointment_core(text, uuid, uuid, uuid, text) from service_role;

drop function public.extend_recurring_break_rule(uuid, date);
drop function public.materialize_recurring_break_rule_core(uuid, date, date, boolean);
drop function public.write_break_reservations(uuid, uuid);
drop function public.recurring_break_scope_overlaps_reservation(uuid, uuid, timestamptz, timestamptz, text[]);
drop function public.recurring_break_resources(uuid, uuid);

commit;
