-- ORDER: app-independent (the cron falls back to materialize_recurring_break_rule until this is applied)
-- 0524 (QA-P5-01, QA-P5-02, PD-P5-01): recurring breaks keep extending past booked days, yield to
-- full-day closures and come back when a closure is removed.
--
-- QA-P5-01: the nightly extension was all-or-nothing, so one far-future appointment on a break slot froze
-- the rule for good. extend_recurring_break_rule now handles each day on its own:
--   * an appointment on an edge of the break shortens that day's break around it; with practitioner
--     calendars on, shortening a studio-wide break also opens that slice for the other practitioners, so it
--     is reported (shortened_shared) and alerted like a skip;
--   * an appointment strictly inside the break, or a clash it cannot shorten around, skips that day and
--     reports it (skipped); an appointment covering the whole break reports covered;
--   * a timed block may sit inside an extended break (PD-P5-01: the break keeps its whole window), which
--     is the only pair the reservation exclusion now lets overlap.
-- QA-P5-02: a full-day closure removes the not-yet-begun break occurrences it covers, and removing or
-- shortening a closure restores them. Begun and completed occurrences are history and are never deleted,
-- so a closure over one is still refused (23P01), exactly like a closure over a completed appointment.
-- Save, edit and timezone rebuild stay strict (materialize_recurring_break_rule): a clash still refuses.
-- No rows change when this is applied. Locks follow 0297: studios row, then the capacity advisory lock,
-- then the rule row.
--
-- LOCK NOTE: the exclusion constraint is rebuilt, which holds ACCESS EXCLUSIVE on
-- studio_calendar_reservations for the GiST build. lock_timeout bounds only the wait for the lock.
begin;
set local lock_timeout = '5s';

do $$
begin
  if (select md5(prosrc) from pg_proc where oid = to_regprocedure('public.materialize_recurring_break_rule(uuid,date)'))
     is distinct from '57b824d2bde3cb3e8ea7d72b80bf1b94' then
    raise exception '0524 preflight: unexpected materialize_recurring_break_rule body' using errcode = 'check_violation';
  end if;
  if (select md5(prosrc) from pg_proc where oid = to_regprocedure('public.find_recurring_break_conflict(uuid,uuid,integer[],time,time,date,uuid)'))
     is distinct from '5ba76468e6f6adb4518c06074bd6af7a' then
    raise exception '0524 preflight: unexpected find_recurring_break_conflict body' using errcode = 'check_violation';
  end if;
  if (select md5(prosrc) from pg_proc where oid = to_regprocedure('public.sync_blockout_to_calendar_reservation()'))
     is distinct from '98610e794e3c2d04534ba929074ab3d0' then
    raise exception '0524 preflight: unexpected sync_blockout_to_calendar_reservation body' using errcode = 'check_violation';
  end if;
  if (select md5(prosrc) from pg_proc where oid = to_regprocedure('public.sync_timed_block_to_calendar_reservation()'))
     is distinct from 'e9d9269a79a8bc12e19a8add4f3eac3f' then
    raise exception '0524 preflight: unexpected sync_timed_block_to_calendar_reservation body' using errcode = 'check_violation';
  end if;
end;
$$;

-- Timed blocks are class [0,1), break occurrences [1,2), every other kind [0,2): only a timed block and a
-- break may overlap. Every other pair keeps its hard per-resource exclusion and its constraint name.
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

-- Whether a reservation of p_source_kind overlaps [p_start, p_end) on the resources a source with this
-- scope reserves (the same resource rule find_recurring_break_conflict uses).
create function public.recurring_break_scope_overlaps_reservation(
  p_studio_id uuid, p_practitioner_id uuid, p_start timestamptz, p_end timestamptz, p_source_kind text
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
      and r.source_kind = p_source_kind
      and r.starts_at < p_end and r.ends_at > p_start
      and case
        when not public.studio_capacity_enabled(p_studio_id) then p_practitioner_id is null and r.resource_key = p_studio_id
        when p_practitioner_id is not null then r.resource_key = p_practitioner_id
        else r.resource_key in (select pr.id from public.practitioners pr where pr.studio_id = p_studio_id)
      end
  );
$$;

revoke execute on function public.recurring_break_scope_overlaps_reservation(uuid, uuid, timestamptz, timestamptz, text) from public;
revoke execute on function public.recurring_break_scope_overlaps_reservation(uuid, uuid, timestamptz, timestamptz, text) from anon;
revoke execute on function public.recurring_break_scope_overlaps_reservation(uuid, uuid, timestamptz, timestamptz, text) from authenticated;
revoke execute on function public.recurring_break_scope_overlaps_reservation(uuid, uuid, timestamptz, timestamptz, text) from service_role;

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
       new.studio_id, new.practitioner_id, new.starts_at, new.ends_at, 'recurring_break_occurrence') then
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

-- One body for every break writer. Strict (p_skip_conflicts = false): any clash raises 23P01, as before.
-- Extending (true): each day is decided on its own and every day that is shortened, skipped or covered is
-- returned, once, on the run that first reaches it (dates after the rule's previous last occurrence).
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
  v_cap_on     boolean;
  v_prev_last  date;
  v_iter       date;
  v_starts_at  timestamptz;
  v_ends_at    timestamptz;
  v_from       timestamptz;
  v_to         timestamptz;
  v_edge       timestamptz;
  v_outcome    text;
  v_constraint text;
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
  v_cap_on := public.studio_capacity_enabled(v_rule.studio_id);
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
      if v_ends_at > now() and not exists (
        select 1 from public.studio_recurring_break_occurrences o
        where o.rule_id = p_rule_id and o.occurrence_date = v_iter
      ) then
        if not p_skip_conflicts then
          if public.recurring_break_scope_overlaps_reservation(
               v_rule.studio_id, v_rule.practitioner_id, v_starts_at, v_ends_at, 'timed_block') then
            raise exclusion_violation using
              message = 'recurring break overlaps an existing timed block',
              constraint = 'no_overlapping_calendar_reservations_per_resource';
          end if;
          insert into public.studio_recurring_break_occurrences
            (rule_id, studio_id, practitioner_id, occurrence_date, starts_at, ends_at)
          values
            (p_rule_id, v_rule.studio_id, v_rule.practitioner_id, v_iter, v_starts_at, v_ends_at)
          on conflict on constraint studio_recurring_break_occurrences_rule_date_unique do nothing;
        else
          -- Shorten the break past every booking on its edges. Bookings are every reservation that is not a
          -- timed block or a break, on the resources this break reserves.
          v_from := v_starts_at;
          v_to := v_ends_at;
          v_outcome := null;
          loop
            select max(r.ends_at) into v_edge
            from public.studio_calendar_reservations r
            where r.studio_id = v_rule.studio_id
              and r.source_kind not in ('timed_block', 'recurring_break_occurrence')
              and r.starts_at <= v_from and r.ends_at > v_from
              and case
                when not v_cap_on then v_rule.practitioner_id is null and r.resource_key = v_rule.studio_id
                when v_rule.practitioner_id is not null then r.resource_key = v_rule.practitioner_id
                else r.resource_key in (select pr.id from public.practitioners pr where pr.studio_id = v_rule.studio_id)
              end;
            exit when v_edge is null;
            v_from := v_edge;
            exit when v_from >= v_to;
          end loop;
          loop
            exit when v_from >= v_to;
            select min(r.starts_at) into v_edge
            from public.studio_calendar_reservations r
            where r.studio_id = v_rule.studio_id
              and r.source_kind not in ('timed_block', 'recurring_break_occurrence')
              and r.starts_at < v_to and r.ends_at >= v_to
              and case
                when not v_cap_on then v_rule.practitioner_id is null and r.resource_key = v_rule.studio_id
                when v_rule.practitioner_id is not null then r.resource_key = v_rule.practitioner_id
                else r.resource_key in (select pr.id from public.practitioners pr where pr.studio_id = v_rule.studio_id)
              end;
            exit when v_edge is null;
            v_to := v_edge;
          end loop;

          if v_from >= v_to then
            v_outcome := 'covered';
          else
            begin
              insert into public.studio_recurring_break_occurrences
                (rule_id, studio_id, practitioner_id, occurrence_date, starts_at, ends_at)
              values
                (p_rule_id, v_rule.studio_id, v_rule.practitioner_id, v_iter, v_from, v_to)
              on conflict on constraint studio_recurring_break_occurrences_rule_date_unique do nothing;
              if v_from <> v_starts_at or v_to <> v_ends_at then
                -- With practitioner calendars on, a studio-wide break is one range copied to every practitioner
                -- (rematerialize_studio_reservations rebuilds each copy from the occurrence), so shortening it
                -- around one practitioner's booking opens that slice for the others: reported like a skip.
                v_outcome := case when v_cap_on and v_rule.practitioner_id is null
                                  then 'shortened_shared' else 'shortened' end;
              end if;
            exception when exclusion_violation then
              -- A booking strictly inside the break: one occurrence cannot be split, so the day is skipped
              -- and reported.
              get stacked diagnostics v_constraint = constraint_name;
              if v_constraint is distinct from 'no_overlapping_calendar_reservations_per_resource' then
                raise;
              end if;
              v_outcome := 'skipped';
            end;
          end if;

          if v_outcome is not null and (v_prev_last is null or v_iter > v_prev_last) then
            skipped_on := v_iter;
            outcome := v_outcome;
            return next;
          end if;
        end if;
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

-- Nightly extension (the cron).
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
