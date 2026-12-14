-- 0493 (QA-P15): keep booked appointment buffers during capacity remaps and enforce
-- trailing buffers before timed breaks, recurring breaks and full-day blockouts.
-- The public slot engines already protect this interval. Match them in staff
-- validation and writes while keeping existing appointment-spacing overrides.
-- Actual overlap still uses the per-resource exclusion. No appointment rows,
-- booked buffers, reservation intervals or grants on existing commands change.
-- ORDER: app-independent (only the database uses what it changes; no app code reads or writes it, now or later)
begin;
set local lock_timeout = '5s';

do $$
begin
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.enforce_appointment_buffer()'))
     is distinct from 'c4a94ee4fc0eac1954d47db87b3675ec' then
    raise exception '0493 preflight: unexpected enforce_appointment_buffer body' using errcode = 'check_violation';
  end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.validate_appointment_availability(uuid,uuid,uuid,timestamptz,timestamptz,uuid,boolean)'))
     is distinct from '43205aad67526e449b2cdfb486cd712e' then
    raise exception '0493 preflight: unexpected validate_appointment_availability body' using errcode = 'check_violation';
  end if;
end;
$$;

-- Constraint: only the candidate's trailing gap extends into a block. Actual
-- overlap still reaches the hard per-resource exclusion, preserving its error.
create function public.appointment_block_buffer_conflict(
  p_studio_id        uuid,
  p_practitioner_id  uuid,
  p_capacity_enabled boolean,
  p_starts_at        timestamptz,
  p_ends_at          timestamptz
) returns boolean
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select exists (
    select 1
      from public.studios s
      join public.studio_calendar_reservations r on r.studio_id = s.id
     where s.id = p_studio_id
       and p_starts_at < p_ends_at
       and r.resource_key = case when p_capacity_enabled then p_practitioner_id else p_studio_id end
       and r.source_kind in ('timed_block', 'recurring_break_occurrence', 'full_day_blockout')
       and r.starts_at >= p_ends_at
       and r.starts_at < p_ends_at + make_interval(mins => greatest(coalesce(s.buffer_minutes, 0), 0))
  );
$$;

revoke all on function public.appointment_block_buffer_conflict(uuid, uuid, boolean, timestamptz, timestamptz)
  from public, anon, authenticated, service_role;

create or replace function public.enforce_appointment_buffer()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_cap boolean;
begin
  if tg_op = 'UPDATE'
     and new.studio_id is not distinct from old.studio_id
     and new.starts_at is not distinct from old.starts_at
     and new.ends_at is not distinct from old.ends_at
     and new.status is not distinct from old.status
     and new.practitioner_id is not distinct from old.practitioner_id
     and new.booked_outside_availability is not distinct from old.booked_outside_availability then
    return new;
  end if;
  if new.status = 'confirmed' then
    v_cap := public.studio_capacity_enabled(new.studio_id);
    if public.appointment_block_buffer_conflict(
         new.studio_id, new.practitioner_id, v_cap, new.starts_at, new.ends_at
       ) or (
         not coalesce(new.booked_outside_availability, false)
         and public.appointment_buffer_conflict(
           new.studio_id, new.practitioner_id, v_cap, new.starts_at, new.ends_at, new.id
         )
       ) then
      raise exception 'appointment_buffer_conflict' using errcode = 'HB001';
    end if;
  end if;
  return new;
end;
$$;

create or replace function public.validate_appointment_availability(
  p_studio_id                 uuid,
  p_practitioner_id           uuid,
  p_service_id                uuid,
  p_starts_at                 timestamptz,
  p_ends_at                   timestamptz,
  p_exclude_appointment_id    uuid    default null,
  p_allow_outside_availability boolean default false
) returns text
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_tz          text;
  v_cap         boolean;
  v_local_start timestamp;
  v_local_end   timestamp;
  v_local_date  date;
  v_end_date    date;
  v_dow         integer;
  v_start_time  time;
  v_end_time    time;
  v_is_open     boolean;
  v_open        time;
  v_close       time;
  v_found       boolean;
begin
  select s.timezone, coalesce(s.practitioner_capacity_enabled, false)
    into v_tz, v_cap
    from public.studios s
   where s.id = p_studio_id;
  if not found then
    return 'invalid_studio';
  end if;

  -- Legacy (capacity OFF): no per-practitioner working-hours window. The buffer
  -- soft-check below still runs (studio-wide) so OFF studios keep their gap.
  if v_cap then
    if not exists (
      select 1 from public.practitioners pr
       where pr.id = p_practitioner_id and pr.studio_id = p_studio_id and pr.active = true
    ) then
      return 'invalid_practitioner';
    end if;

    if p_service_id is not null and not exists (
      select 1 from public.service_practitioners sp
       where sp.service_id = p_service_id and sp.practitioner_id = p_practitioner_id
    ) then
      return 'not_eligible';
    end if;

    v_local_start := p_starts_at at time zone v_tz;
    v_local_end   := p_ends_at   at time zone v_tz;
    v_local_date  := v_local_start::date;
    v_end_date    := v_local_end::date;
    v_dow         := extract(dow from v_local_start)::int;
    v_start_time  := v_local_start::time;
    v_end_time    := v_local_end::time;

    -- Full-day blockout — NEVER bypassed by the owner override.
    if exists (
      select 1 from public.studio_blockouts b
       where b.studio_id = p_studio_id
         and b.starts_on <= v_local_date and b.ends_on >= v_local_date
    ) then
      return 'practitioner_closed';
    end if;

    -- Working-hours window — the ONLY thing the owner override may bypass.
    if not p_allow_outside_availability then
      v_found := false;
      select o.is_open, o.open_time, o.close_time into v_is_open, v_open, v_close
        from public.studio_availability_overrides o
       where o.studio_id = p_studio_id and o.effective_date = v_local_date
         and (o.practitioner_id = p_practitioner_id or o.practitioner_id is null)
       order by (o.practitioner_id is not null) desc
       limit 1;
      if found then v_found := true; end if;

      if not v_found then
        select d.is_open, d.open_time, d.close_time into v_is_open, v_open, v_close
          from public.studio_availability_default d
         where d.studio_id = p_studio_id and d.day_of_week = v_dow
           and (d.practitioner_id = p_practitioner_id or d.practitioner_id is null)
         order by (d.practitioner_id is not null) desc
         limit 1;
        if found then v_found := true; end if;
      end if;

      if not v_found or not coalesce(v_is_open, false) or v_open is null or v_close is null then
        return 'practitioner_closed';
      end if;
      if v_end_date <> v_local_date then
        return 'outside_availability';
      end if;
      if v_start_time < v_open or v_end_time > v_close then
        return 'outside_availability';
      end if;
    end if;
  end if;

  -- Structural reservations keep their exact intervals. An owner may override
  -- appointment spacing, but the trailing buffer must still end before a block.
  if public.appointment_block_buffer_conflict(
       p_studio_id, p_practitioner_id, v_cap, p_starts_at, p_ends_at
     ) then
    return 'buffer_conflict';
  end if;

  -- SOFT buffer/gap (0152). Enforced for normal bookings on BOTH capacity modes;
  -- bypassed only for an authenticated internal owner override. Actual-interval
  -- overlap is NOT checked here — the per-resource GiST exclusion is the final
  -- race-safe authority (23P01) and is never bypassable.
  if not p_allow_outside_availability then
    if public.appointment_buffer_conflict(
         p_studio_id, p_practitioner_id, v_cap,
         p_starts_at, p_ends_at, p_exclude_appointment_id
       ) then
      return 'buffer_conflict';
    end if;
  end if;

  return 'ok';
end;
$$;

commit;
