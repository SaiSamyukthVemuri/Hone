-- Rollback for 0524. Refuses while any timed block overlaps a break occurrence on the same resource: the
-- previous exclusion constraint cannot hold then, and this file deletes no calendar row to make it fit.
-- Break occurrences that 0524 shortened stay as they are (they satisfy the previous constraint). Roll the
-- application back first or not at all: the cron falls back to materialize_recurring_break_rule.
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
    raise exception '0524 rollback refused: a timed block overlaps a recurring break; resolve it first' using errcode = 'check_violation';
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

revoke execute on function public.sync_blockout_to_calendar_reservation() from public;
revoke execute on function public.sync_blockout_to_calendar_reservation() from anon;
revoke execute on function public.sync_blockout_to_calendar_reservation() from authenticated;
revoke execute on function public.sync_timed_block_to_calendar_reservation() from public;
revoke execute on function public.sync_timed_block_to_calendar_reservation() from anon;
revoke execute on function public.sync_timed_block_to_calendar_reservation() from authenticated;

drop function public.extend_recurring_break_rule(uuid, date);
drop function public.materialize_recurring_break_rule_core(uuid, date, date, boolean);
drop function public.recurring_break_scope_overlaps_reservation(uuid, uuid, timestamptz, timestamptz, text);

commit;
