-- ORDER: apply this BEFORE the application change ships
-- (The cron route also falls back to materialize_recurring_break_rule while extend_recurring_break_rule is missing.)
-- 0524 (QA-P5-01, QA-P5-02, PD-P5-01; Sam 17 Dec 2026): recurring breaks keep extending past booked days, yield
-- to full-day closures, come back when a closure is removed, and never make anyone available by accident.
--
-- Model. A break occurrence always holds its rule's time range: it is the fact the calendar draws. Each
-- resource's reservation copy (the studio when practitioner calendars are off; each practitioner, or the one
-- practitioner of a scoped break, when on) is that range minus THAT resource's own bookings, written by one
-- private writer, write_break_reservations. So one practitioner's booking trims only that practitioner's copy.
--   * a booking on an edge trims the copy (clipped); one covering the whole break leaves no copy (covered);
--   * a booking strictly inside keeps the larger side and reports the smaller side as reopened (interior);
--     the copy cannot be split, since one row per source and resource is the key the appointment upsert uses;
--   * a copy that a concurrent write prevented is reported (contended) and repaired by the nightly run;
--   * a copy regrows as soon as the booking that trimmed it is cancelled, deleted, moved or reassigned.
-- A timed block may sit inside a break (PD-P5-01: the break keeps its whole window); new timed blocks over a
-- break are still refused. Every other pair keeps the hard per-resource exclusion.
-- QA-P5-02: a full-day closure removes the not-yet-begun break occurrences it covers; removing or shortening it
-- restores them. Begun and completed occurrences are history and are never deleted or changed.
-- Save, edit and timezone rebuild stay strict (materialize_recurring_break_rule): any clash still refuses.
-- No rows change when this is applied. Locks follow 0297 (studios row, then the capacity advisory lock); the
-- appointment trigger takes no new lock and relies on the exclusion constraint.
--
-- LOCK NOTE: the exclusion constraint is rebuilt, which holds ACCESS EXCLUSIVE on
-- studio_calendar_reservations for the GiST build. lock_timeout bounds only the wait for the lock.
begin;
set local lock_timeout = '5s';

do $$
declare
  v_expected constant text[][] := array[
    ['public.materialize_recurring_break_rule(uuid,date)', '57b824d2bde3cb3e8ea7d72b80bf1b94'],
    ['public.find_recurring_break_conflict(uuid,uuid,integer[],time,time,date,uuid)', '5ba76468e6f6adb4518c06074bd6af7a'],
    ['public.sync_blockout_to_calendar_reservation()', '98610e794e3c2d04534ba929074ab3d0'],
    ['public.sync_timed_block_to_calendar_reservation()', 'e9d9269a79a8bc12e19a8add4f3eac3f'],
    ['public.sync_recurring_break_occurrence_to_calendar_reservation()', 'f8eb61d16f6525e2237258f4668e2945'],
    ['public.rematerialize_studio_reservations(uuid)', '11b009af1cd228c32fe64578081e6ae9'],
    ['public.sync_appointment_to_calendar_reservation()', '984149ffa75800927dc24035429cdef6']
  ];
  i integer;
begin
  for i in 1 .. array_length(v_expected, 1) loop
    if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure(v_expected[i][1]))
       is distinct from v_expected[i][2] then
      raise exception '0524 preflight: unexpected body for %', v_expected[i][1] using errcode = 'check_violation';
    end if;
  end loop;
end;
$$;

-- Timed blocks are class [0,1), break copies [1,2), every other kind [0,2): only a timed block and a break may
-- overlap. Every other pair keeps its hard per-resource exclusion and its constraint name.
alter table public.studio_calendar_reservations drop constraint no_overlapping_calendar_reservations_per_resource;
alter table public.studio_calendar_reservations add constraint no_overlapping_calendar_reservations_per_resource
  exclude using gist (
    resource_key with =,
    tstzrange(starts_at, ends_at, '[)') with &&,
    int4range(
      case when source_kind = 'recurring_break_occurrence' then 1 else 0 end,
      case when source_kind = 'timed_block' then 1 else 2 end,
      '[)'
    ) with &&
  );

-- Whether a reservation of one of p_source_kinds (null: any kind) overlaps [p_start, p_end) on the resources a
-- source with this scope reserves.
create function public.recurring_break_scope_overlaps_reservation(
  p_studio_id uuid, p_practitioner_id uuid, p_start timestamptz, p_end timestamptz, p_source_kinds text[]
)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select exists (
    select 1
    from public.studio_calendar_reservations r
    where r.studio_id = p_studio_id
      and (p_source_kinds is null or r.source_kind = any (p_source_kinds))
      and r.starts_at < p_end and r.ends_at > p_start
      and case
        when not public.studio_capacity_enabled(p_studio_id) then p_practitioner_id is null and r.resource_key = p_studio_id
        when p_practitioner_id is not null then r.resource_key = p_practitioner_id
        else r.resource_key in (select pr.id from public.practitioners pr where pr.studio_id = p_studio_id)
      end
  );
$$;

revoke execute on function public.recurring_break_scope_overlaps_reservation(uuid, uuid, timestamptz, timestamptz, text[]) from public;
revoke execute on function public.recurring_break_scope_overlaps_reservation(uuid, uuid, timestamptz, timestamptz, text[]) from anon;
revoke execute on function public.recurring_break_scope_overlaps_reservation(uuid, uuid, timestamptz, timestamptz, text[]) from authenticated;
revoke execute on function public.recurring_break_scope_overlaps_reservation(uuid, uuid, timestamptz, timestamptz, text[]) from service_role;

-- The one writer of break copies. For each resource the occurrence reserves (or only p_resource_key), the copy
-- is the occurrence range minus that resource's bookings (every reservation that is not a timed block or a
-- break). Rows are rewritten only when they change. Returns the worst outcome over the resources written:
-- kept < clipped < covered < interior < contended.
create function public.write_break_reservations(p_occurrence_id uuid, p_resource_key uuid default null)
returns text
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_occ        public.studio_recurring_break_occurrences%rowtype;
  v_cap_on     boolean;
  v_resources  uuid[];
  v_rk         uuid;
  v_cursor     timestamptz;
  v_best_s     timestamptz;
  v_best_e     timestamptz;
  v_gaps       integer;
  v_outcome    text;
  v_worst      text := 'kept';
  v_have_s     timestamptz;
  v_have_e     timestamptz;
  v_have       boolean;
  v_constraint text;
  b            record;
  c_rank constant text[] := array['kept', 'clipped', 'covered', 'interior', 'contended'];
begin
  select * into v_occ from public.studio_recurring_break_occurrences o where o.id = p_occurrence_id;
  if not found then
    return null;
  end if;
  v_cap_on := public.studio_capacity_enabled(v_occ.studio_id);
  if v_occ.practitioner_id is not null then
    v_resources := case when v_cap_on then array[v_occ.practitioner_id] else array[]::uuid[] end;
  elsif v_cap_on then
    select coalesce(array_agg(pr.id order by pr.id), array[]::uuid[]) into v_resources
    from public.practitioners pr where pr.studio_id = v_occ.studio_id;
  else
    v_resources := array[v_occ.studio_id];
  end if;

  if p_resource_key is null then
    delete from public.studio_calendar_reservations r
     where r.source_kind = 'recurring_break_occurrence' and r.source_id = v_occ.id
       and not (r.resource_key = any (v_resources));
  else
    v_resources := case when p_resource_key = any (v_resources) then array[p_resource_key] else array[]::uuid[] end;
  end if;

  foreach v_rk in array v_resources loop
    v_cursor := v_occ.starts_at;
    v_best_s := null;
    v_best_e := null;
    v_gaps := 0;
    for b in
      select r.starts_at, r.ends_at
      from public.studio_calendar_reservations r
      where r.studio_id = v_occ.studio_id
        and r.resource_key = v_rk
        and r.source_kind not in ('timed_block', 'recurring_break_occurrence')
        and r.starts_at < v_occ.ends_at and r.ends_at > v_occ.starts_at
      order by r.starts_at
    loop
      if b.starts_at > v_cursor then
        v_gaps := v_gaps + 1;
        if v_best_s is null or least(b.starts_at, v_occ.ends_at) - v_cursor > v_best_e - v_best_s then
          v_best_s := v_cursor;
          v_best_e := least(b.starts_at, v_occ.ends_at);
        end if;
      end if;
      v_cursor := greatest(v_cursor, b.ends_at);
    end loop;
    if v_cursor < v_occ.ends_at then
      v_gaps := v_gaps + 1;
      if v_best_s is null or v_occ.ends_at - v_cursor > v_best_e - v_best_s then
        v_best_s := v_cursor;
        v_best_e := v_occ.ends_at;
      end if;
    end if;
    v_outcome := case
      when v_gaps = 0 then 'covered'
      when v_gaps > 1 then 'interior'
      when v_best_s = v_occ.starts_at and v_best_e = v_occ.ends_at then 'kept'
      else 'clipped'
    end;

    select r.starts_at, r.ends_at, true into v_have_s, v_have_e, v_have
    from public.studio_calendar_reservations r
    where r.source_kind = 'recurring_break_occurrence' and r.source_id = v_occ.id and r.resource_key = v_rk;
    if not coalesce(v_have, false) or v_have_s is distinct from v_best_s or v_have_e is distinct from v_best_e then
      delete from public.studio_calendar_reservations r
       where r.source_kind = 'recurring_break_occurrence' and r.source_id = v_occ.id and r.resource_key = v_rk;
      if v_best_s is not null then
        begin
          insert into public.studio_calendar_reservations
            (studio_id, practitioner_id, resource_key, source_kind, source_id, starts_at, ends_at)
          values
            (v_occ.studio_id, case when v_cap_on then v_rk end, v_rk, 'recurring_break_occurrence', v_occ.id,
             v_best_s, v_best_e);
        exception when exclusion_violation then
          get stacked diagnostics v_constraint = constraint_name;
          if v_constraint is distinct from 'no_overlapping_calendar_reservations_per_resource' then
            raise;
          end if;
          v_outcome := 'contended';
        end;
      end if;
    end if;
    v_have := null;

    if array_position(c_rank, v_outcome) > array_position(c_rank, v_worst) then
      v_worst := v_outcome;
    end if;
  end loop;
  return v_worst;
end;
$$;

revoke execute on function public.write_break_reservations(uuid, uuid) from public;
revoke execute on function public.write_break_reservations(uuid, uuid) from anon;
revoke execute on function public.write_break_reservations(uuid, uuid) from authenticated;
revoke execute on function public.write_break_reservations(uuid, uuid) from service_role;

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
  perform public.write_break_reservations(new.id);
  return null;
end;
$$;

-- A new timed block, or one whose time or scope changes, is still refused over a break (PD-P5-01).
-- The studio lock trigger (_00_lock_trg) serializes this check with every break writer.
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
  if (tg_op = 'INSERT'
      or (new.studio_id, new.practitioner_id, new.starts_at, new.ends_at)
         is distinct from (old.studio_id, old.practitioner_id, old.starts_at, old.ends_at))
     and public.recurring_break_scope_overlaps_reservation(
       new.studio_id, new.practitioner_id, new.starts_at, new.ends_at, array['recurring_break_occurrence']) then
    raise exclusion_violation using
      message = 'timed block overlaps an existing recurring break',
      constraint = 'no_overlapping_calendar_reservations_per_resource';
  end if;
  perform public.sync_scoped_calendar_reservation(
    new.studio_id, new.practitioner_id, 'timed_block', new.id, new.starts_at, new.ends_at);
  return null;
end;
$$;

revoke execute on function public.sync_timed_block_to_calendar_reservation() from public;
revoke execute on function public.sync_timed_block_to_calendar_reservation() from anon;
revoke execute on function public.sync_timed_block_to_calendar_reservation() from authenticated;

-- One body for every break writer. Strict (p_skip_conflicts = false): any clash in scope raises 23P01, as
-- before. Extending (true): occurrences are always written at the rule's range and the writer trims each copy;
-- every new day that is not kept is returned once, on the run that first reaches it, and every existing
-- future occurrence in range is re-written (nightly repair; unchanged copies are not touched).
create function public.materialize_recurring_break_rule_core(
  p_rule_id        uuid,
  p_from           date,
  p_horizon_end    date,
  p_skip_conflicts boolean
) returns table (skipped_on date, outcome text)
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_studio     uuid;
  v_rule       public.studio_recurring_break_rules%rowtype;
  v_studio_tz  text;
  v_prev_last  date;
  v_iter       date;
  v_starts_at  timestamptz;
  v_ends_at    timestamptz;
  v_occ_id     uuid;
  v_outcome    text;
begin
  select r.studio_id into v_studio from public.studio_recurring_break_rules r where r.id = p_rule_id;
  if v_studio is null then
    return;
  end if;
  perform 1 from public.studios s where s.id = v_studio for no key update;
  perform public.acquire_studio_capacity_lock(v_studio);

  select * into v_rule from public.studio_recurring_break_rules r
    where r.id = p_rule_id for update;
  if not found or not v_rule.active then
    return;
  end if;

  select coalesce(s.timezone, 'America/Toronto') into v_studio_tz
  from public.studios s where s.id = v_rule.studio_id;
  select max(o.occurrence_date) into v_prev_last
  from public.studio_recurring_break_occurrences o where o.rule_id = p_rule_id;

  v_iter := greatest(p_from, (now() at time zone v_studio_tz)::date);
  while v_iter <= p_horizon_end loop
    if extract(dow from v_iter)::integer = any (v_rule.days_of_week)
       -- A closed (blocked-out) date carries no break.
       and not exists (
         select 1 from public.studio_blockouts b
          where b.studio_id = v_rule.studio_id and b.starts_on <= v_iter and b.ends_on >= v_iter
       ) then
      v_starts_at := (v_iter::text || ' ' || v_rule.start_local_time::text)::timestamp at time zone v_studio_tz;
      v_ends_at   := (v_iter::text || ' ' || v_rule.end_local_time::text)::timestamp at time zone v_studio_tz;
      if v_ends_at > now() then
        select o.id into v_occ_id from public.studio_recurring_break_occurrences o
          where o.rule_id = p_rule_id and o.occurrence_date = v_iter;
        if v_occ_id is null then
          if not p_skip_conflicts and public.recurring_break_scope_overlaps_reservation(
               v_rule.studio_id, v_rule.practitioner_id, v_starts_at, v_ends_at, null) then
            raise exclusion_violation using
              message = 'recurring break overlaps an existing calendar reservation',
              constraint = 'no_overlapping_calendar_reservations_per_resource';
          end if;
          insert into public.studio_recurring_break_occurrences
            (rule_id, studio_id, practitioner_id, occurrence_date, starts_at, ends_at)
          values
            (p_rule_id, v_rule.studio_id, v_rule.practitioner_id, v_iter, v_starts_at, v_ends_at)
          returning id into v_occ_id;
          if p_skip_conflicts then
            v_outcome := public.write_break_reservations(v_occ_id);
            if v_outcome is distinct from 'kept' and (v_prev_last is null or v_iter > v_prev_last) then
              skipped_on := v_iter;
              outcome := v_outcome;
              return next;
            end if;
          end if;
        elsif p_skip_conflicts then
          perform public.write_break_reservations(v_occ_id);
        end if;
        v_occ_id := null;
      end if;
    end if;
    v_iter := v_iter + 1;
  end loop;
end;
$$;

revoke execute on function public.materialize_recurring_break_rule_core(uuid, date, date, boolean) from public;
revoke execute on function public.materialize_recurring_break_rule_core(uuid, date, date, boolean) from anon;
revoke execute on function public.materialize_recurring_break_rule_core(uuid, date, date, boolean) from authenticated;
revoke execute on function public.materialize_recurring_break_rule_core(uuid, date, date, boolean) from service_role;

-- Strict: save, edit and the timezone rebuild. Same signature and privileges as before.
create or replace function public.materialize_recurring_break_rule(
  p_rule_id      uuid,
  p_horizon_end  date
) returns void
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  perform public.materialize_recurring_break_rule_core(p_rule_id, '-infinity'::date, p_horizon_end, false);
end;
$$;

revoke execute on function public.materialize_recurring_break_rule(uuid, date) from public;
revoke execute on function public.materialize_recurring_break_rule(uuid, date) from anon;
revoke execute on function public.materialize_recurring_break_rule(uuid, date) from authenticated;
grant execute on function public.materialize_recurring_break_rule(uuid, date) to service_role;

-- Nightly extension and repair (the cron).
create function public.extend_recurring_break_rule(
  p_rule_id      uuid,
  p_horizon_end  date
) returns table (skipped_on date, outcome text)
language sql
security definer
set search_path = pg_catalog, pg_temp
as $$
  select c.skipped_on, c.outcome
  from public.materialize_recurring_break_rule_core(p_rule_id, '-infinity'::date, p_horizon_end, true) c;
$$;

revoke execute on function public.extend_recurring_break_rule(uuid, date) from public;
revoke execute on function public.extend_recurring_break_rule(uuid, date) from anon;
revoke execute on function public.extend_recurring_break_rule(uuid, date) from authenticated;
grant execute on function public.extend_recurring_break_rule(uuid, date) to service_role;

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
  -- 0524: break copies last, through the one writer, so each copy is trimmed by its own resource's bookings.
  for r in
    select id from public.studio_recurring_break_occurrences where studio_id = p_studio_id order by id
  loop
    perform public.write_break_reservations(r.id);
  end loop;
end;
$$;

create or replace function public.sync_appointment_to_calendar_reservation()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_rk     uuid;
  v_old_rk uuid;
  r        record;
begin
  if tg_op = 'DELETE' then
    delete from public.studio_calendar_reservations
      where source_kind = 'appointment' and source_id = old.id;
  elsif new.status in ('confirmed', 'completed') then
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

  -- 0524: a released, moved or reassigned booking regrows the break copies it was trimming on its old resource.
  -- No lock is taken here (some appointment writers hold no studio lock); the exclusion constraint keeps it safe
  -- and the writer reports a copy it could not write, which the nightly extension repairs.
  if tg_op = 'INSERT' then
    return null;
  end if;
  if tg_op = 'UPDATE' then
    if new.status in ('confirmed', 'completed')
       and (new.studio_id, new.practitioner_id, new.starts_at, new.ends_at)
           is not distinct from (old.studio_id, old.practitioner_id, old.starts_at, old.ends_at) then
      return null;
    end if;
  end if;
  if old.status in ('confirmed', 'completed') then
    v_old_rk := case when public.studio_capacity_enabled(old.studio_id) then old.practitioner_id else old.studio_id end;
    for r in
      select o.id from public.studio_recurring_break_occurrences o
      where o.studio_id = old.studio_id
        and o.starts_at < old.ends_at and o.ends_at > old.starts_at
        and o.ends_at > now()
      order by o.id
    loop
      perform public.write_break_reservations(r.id, v_old_rk);
    end loop;
  end if;

  return null;
end;
$$;

-- The save-time check ignores closed dates, matching the materializer.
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
    cross join generate_series(
      date_trunc('day', now() at time zone cfg.tz),
      p_horizon_end::timestamp,
      interval '1 day'
    ) d
    where (extract(dow from d)::int) = any (p_days_of_week)
      and ((d::date || ' ' || p_end_local::text)::timestamp at time zone cfg.tz) > now()
      and not exists (
        select 1 from public.studio_blockouts b
         where b.studio_id = p_studio_id and b.starts_on <= d::date and b.ends_on >= d::date
      )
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

-- A closure removes the not-yet-begun breaks it covers; removing or shortening it restores the dates it
-- held (up to the break horizon). The studio lock trigger has already locked this studio.
create or replace function public.sync_blockout_to_calendar_reservation()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_tz    text;
  v_start timestamptz;
  v_end   timestamptz;
  r_rule  record;
begin
  if tg_op = 'UPDATE' and new.studio_id is distinct from old.studio_id then
    raise exception 'a full-day blockout cannot move to another studio' using errcode = 'check_violation';
  end if;

  if tg_op = 'DELETE' then
    delete from public.studio_calendar_reservations
      where source_kind = 'full_day_blockout' and source_id = old.id;
  else
    select coalesce(s.timezone, 'America/Toronto') into v_tz
    from public.studios s where s.id = new.studio_id;

    v_start := (new.starts_on::timestamp) at time zone v_tz;
    v_end   := ((new.ends_on + 1)::timestamp) at time zone v_tz;

    -- Begun and completed occurrences are history and stay; one inside the closure still refuses it.
    delete from public.studio_recurring_break_occurrences o
     where o.studio_id = new.studio_id
       and o.rule_id is not null
       and o.starts_at < v_end and o.ends_at > v_start
       and o.starts_at > now();

    perform public.fanout_studio_wide_reservation(
      new.studio_id, 'full_day_blockout', new.id, v_start, v_end);
  end if;

  if tg_op in ('DELETE', 'UPDATE') then
    select coalesce(s.timezone, 'America/Toronto') into v_tz
    from public.studios s where s.id = old.studio_id;
    if v_tz is not null then
      for r_rule in
        select r.id from public.studio_recurring_break_rules r
        where r.studio_id = old.studio_id and r.active
        order by r.id
      loop
        perform public.materialize_recurring_break_rule_core(
          r_rule.id,
          old.starts_on,
          least(old.ends_on, ((now() at time zone v_tz)::date) + public.recurring_break_horizon_days()),
          true);
      end loop;
    end if;
  end if;
  return null;
end;
$$;

revoke execute on function public.sync_blockout_to_calendar_reservation() from public;
revoke execute on function public.sync_blockout_to_calendar_reservation() from anon;
revoke execute on function public.sync_blockout_to_calendar_reservation() from authenticated;

commit;
