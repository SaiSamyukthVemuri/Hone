-- ORDER: apply this BEFORE the application change ships
-- 0743: recurring breaks keep extending past booked days, yield to full-day closures and return when one is removed.
-- An occurrence keeps its rule's range; each resource's reservation copy is that range minus that resource's bookings.
-- 0384 may be applied or not. This file carries its rule (reservations end at the visit's actual end), and 0384 refuses to run after it.
-- LOCK: rebuilding the exclusion constraint holds ACCESS EXCLUSIVE on studio_calendar_reservations for the whole index build.
begin;
set local lock_timeout = '5s';

-- rematerialize_studio_reservations may hold the 0384 body (first) or, where 0384 is not applied, the 0137 body.
do $$
declare
  v_expected constant text[][] := array[
    ['public.materialize_recurring_break_rule(uuid,date)', '57b824d2bde3cb3e8ea7d72b80bf1b94'],
    ['public.find_recurring_break_conflict(uuid,uuid,integer[],time,time,date,uuid)', '5ba76468e6f6adb4518c06074bd6af7a'],
    ['public.sync_blockout_to_calendar_reservation()', '98610e794e3c2d04534ba929074ab3d0'],
    ['public.sync_timed_block_to_calendar_reservation()', 'e9d9269a79a8bc12e19a8add4f3eac3f'],
    ['public.sync_recurring_break_occurrence_to_calendar_reservation()', 'f8eb61d16f6525e2237258f4668e2945'],
    ['public.rematerialize_studio_reservations(uuid)', '11b009af1cd228c32fe64578081e6ae9 c7781f3d2a0d698072b42ee050b429d9'],
    ['public.sync_appointment_to_calendar_reservation()', '984149ffa75800927dc24035429cdef6'],
    ['public.cancel_appointment_core(text,uuid,uuid,uuid,text)', 'ec7d9c318f8b948a99208c0b10b1cbd3']
  ];
  i integer;
  v_md5 text;
begin
  for i in 1 .. array_length(v_expected, 1) loop
    select md5(p.prosrc) into v_md5 from pg_proc p where p.oid = to_regprocedure(v_expected[i][1]);
    if v_md5 is null or not (v_md5 = any (string_to_array(v_expected[i][2], ' '))) then
      raise exception '0743 preflight: unexpected body for %', v_expected[i][1] using errcode = 'check_violation';
    end if;
    if v_expected[i][1] = 'public.rematerialize_studio_reservations(uuid)' then
      perform set_config('hone.replaced_rematerialize_md5', v_md5, true);
    end if;
  end loop;
end;
$$;

-- Only a timed block [0,1) and a break copy [1,2) may overlap; every other kind is [0,2) and keeps the hard exclusion.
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

-- True when a reservation of one of p_source_kinds (null: any) overlaps the range on the resources this scope reserves.
create function public.recurring_break_scope_overlaps_reservation(
  p_studio_id uuid, p_practitioner_id uuid, p_start timestamptz, p_end timestamptz, p_source_kinds text[]
)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  with cap as (select public.studio_capacity_enabled(p_studio_id) as is_on),
  scope as (
    select p_studio_id as rk from cap where not cap.is_on and p_practitioner_id is null
    union all
    select p_practitioner_id from cap where cap.is_on and p_practitioner_id is not null
    union all
    select pr.id from cap join public.practitioners pr on pr.studio_id = p_studio_id
     where cap.is_on and p_practitioner_id is null
  )
  select exists (
    select 1
    from scope
    join public.studio_calendar_reservations r
      on r.resource_key = scope.rk
     and tstzrange(r.starts_at, r.ends_at, '[)') && tstzrange(p_start, p_end, '[)')
    where r.studio_id = p_studio_id
      and (p_source_kinds is null or r.source_kind = any (p_source_kinds))
  );
$$;

revoke execute on function public.recurring_break_scope_overlaps_reservation(uuid, uuid, timestamptz, timestamptz, text[]) from public;
revoke execute on function public.recurring_break_scope_overlaps_reservation(uuid, uuid, timestamptz, timestamptz, text[]) from anon;
revoke execute on function public.recurring_break_scope_overlaps_reservation(uuid, uuid, timestamptz, timestamptz, text[]) from authenticated;
revoke execute on function public.recurring_break_scope_overlaps_reservation(uuid, uuid, timestamptz, timestamptz, text[]) from service_role;

-- The one writer of break copies. Its range test uses the exclusion constraint's index. Returns the worst outcome: kept < clipped < covered < interior < contended.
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
  -- The row lock comes first: two releases inside one break must each see the other's result.
  select * into v_occ from public.studio_recurring_break_occurrences o where o.id = p_occurrence_id for update;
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
        and tstzrange(r.starts_at, r.ends_at, '[)') && tstzrange(v_occ.starts_at, v_occ.ends_at, '[)')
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
      -- Delete and insert share one subtransaction: a replacement a concurrent booking blocks keeps the old copy.
      begin
        delete from public.studio_calendar_reservations r
         where r.source_kind = 'recurring_break_occurrence' and r.source_id = v_occ.id and r.resource_key = v_rk;
        if v_best_s is not null then
          insert into public.studio_calendar_reservations
            (studio_id, practitioner_id, resource_key, source_kind, source_id, starts_at, ends_at)
          values
            (v_occ.studio_id, case when v_cap_on then v_rk end, v_rk, 'recurring_break_occurrence', v_occ.id,
             v_best_s, v_best_e);
        end if;
      exception when exclusion_violation then
        get stacked diagnostics v_constraint = constraint_name;
        if v_constraint is distinct from 'no_overlapping_calendar_reservations_per_resource' then
          raise;
        end if;
        v_outcome := 'contended';
      end;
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

-- The rollback reads this to restore the rematerialize body that was live before (0384 or 0137).
do $$
begin
  execute format('comment on function public.write_break_reservations(uuid, uuid) is %L',
    'rematerialize_studio_reservations before 0743: ' || current_setting('hone.replaced_rematerialize_md5'));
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
  perform public.write_break_reservations(new.id);
  return null;
end;
$$;

-- A new, moved or rescoped timed block is still refused over a break.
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

-- Strict (p_skip_conflicts = false) refuses any clash; extending (true) trims copies and returns each new day not kept in full.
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
  -- Break copies go last: each is trimmed by its own resource's bookings.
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

  -- No lock is taken here: some appointment writers hold no studio lock, so the exclusion constraint decides.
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

    -- Begun and completed breaks are history; one inside the closure still refuses it.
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

-- The 0220 body, except for the lock order: a cancel that held only the visit row deadlocked with a closure save.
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

  -- Studio row, capacity lock, visit row: the order every other visit command uses.
  v_appt := public.lock_appointment_for_command(p_appointment_id, p_studio_id);
  if v_appt.id is null then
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

commit;
