-- 0565 — HON-48 slice 1b: an owner-controlled "practitioner hours" switch.
-- (Rebuilt from the never-applied 0417 of #1977 on current main; no redefined function changed since.)
-- ORDER: apply this BEFORE the application change ships
--
-- Until now per-practitioner WORKING HOURS existed only in capacity mode
-- (studios.practitioner_capacity_enabled): the 0135 guard refused a scoped
-- availability row while capacity was off, and every reader ignored scoped rows
-- while capacity was off. Capacity mode also brings per-practitioner resource
-- keys (parallel bookings) and per-practitioner blocks and breaks.
--
-- This adds studios.practitioner_hours_enabled, OFF by default, which turns on
-- ONLY the hours: weekly hours and date overrides per practitioner. Nothing
-- else changes when it is on and capacity is off:
--   * reservations stay keyed to the studio: no parallel bookings;
--   * blocks and repeating breaks stay studio-wide (their scope guards still
--     require capacity): no copied or per-practitioner blocks;
--   * service eligibility and the buffer scope still follow capacity.
--
-- ONE RULE, ONE HELPER. studio_practitioner_hours_on(studio) =
-- capacity OR practitioner_hours_enabled. Every place that decided whether a
-- practitioner's OWN hours apply now asks it instead of capacity:
--   * guard_availability_practitioner_scope (0135) and validate_schedule_scope
--     (0150): whether a scoped hours row may be written;
--   * validate_appointment_availability (0152): staff booking and moves. With
--     capacity off and hours on it now checks the target practitioner's window
--     (and studio blockouts); before, a capacity-off studio had no DB window
--     check at all;
--   * public_booking_slot_candidates_for_practitioner (0219) and
--     validate_public_booking_slot_v2 (0222): the public practitioner path;
--   * validate_public_reschedule_slot (0171) and its membership gate
--     public_reschedule_slot_candidates (0209): public reschedule of a booking
--     that has a practitioner (its TypeScript loader moves with it).
-- In validate_appointment_availability the active-practitioner and service
-- eligibility checks stay capacity rules: with capacity off a time-only move
-- of an appointment whose practitioner is now inactive stays possible, as the
-- app's move loader offers it, and reads that practitioner's own window.
-- The precedence is unchanged everywhere: personal date override, else studio
-- date override, else personal weekday, else studio weekday. Each redefined
-- body is its source verbatim except for the lines marked "0565".
--
-- With the switch OFF (the default) every function returns exactly what it did
-- before: studio_practitioner_hours_on = capacity.
--
-- Turning the switch OFF keeps the saved rows, dormant, the same way a capacity
-- rollback keeps them; the readers ignore them again.
--
-- GRANTS: new functions are SECURITY DEFINER and service_role-only (revoked
-- from public, anon and authenticated by name). Redefined functions keep their
-- grants; the readers' grants are re-asserted below.
--
-- NOT hosted-applied. Stacks on 0564. Down file:
-- supabase/rollbacks/0565_practitioner_hours_switch.down.sql

begin;
set local lock_timeout = '5s';

alter table public.studios
  add column if not exists practitioner_hours_enabled boolean not null default false;

comment on column public.studios.practitioner_hours_enabled is
  'HON-48 (0565): owner switch for per-practitioner working hours without capacity mode. Read through studio_practitioner_hours_on().';

create or replace function public.studio_practitioner_hours_on(p_studio_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select coalesce(
    (select s.practitioner_capacity_enabled is true or s.practitioner_hours_enabled is true
       from public.studios s where s.id = p_studio_id),
    false);
$$;

-- The owner's switch. 0150's lock order and owner gate.
-- 'ok' | 'studio_not_found' | 'not_authorized' | 'invalid_request'.
create or replace function public.set_practitioner_hours_enabled(
  p_studio_id             uuid,
  p_actor_practitioner_id uuid,
  p_enabled               boolean
) returns text
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare v_gate text;
begin
  if p_enabled is null then
    return 'invalid_request';
  end if;
  v_gate := public.lock_studio_and_assert_owner(p_studio_id, p_actor_practitioner_id);
  if v_gate <> 'ok' then return v_gate; end if;
  update public.studios s set practitioner_hours_enabled = p_enabled where s.id = p_studio_id;
  return 'ok';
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
  v_hours       boolean;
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
  -- 0565: per-practitioner WORKING HOURS are on when capacity is on OR the
  -- owner's separate practitioner-hours switch is on. Capacity alone still
  -- decides eligibility, the buffer scope and every resource key below.
  v_hours := public.studio_practitioner_hours_on(p_studio_id);

  -- Legacy (capacity OFF): no per-practitioner working-hours window. The buffer
  -- soft-check below still runs (studio-wide) so OFF studios keep their gap.
  if v_cap or (v_hours and p_practitioner_id is not null) then
    if v_cap and not exists (
      select 1 from public.practitioners pr
       where pr.id = p_practitioner_id and pr.studio_id = p_studio_id and pr.active = true
    ) then
      return 'invalid_practitioner';
    end if;

    if v_cap and p_service_id is not null and not exists (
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

create or replace function public.public_booking_slot_candidates_for_practitioner(
  p_studio_id        uuid,
  p_local_date       date,
  p_duration_minutes integer,
  p_practitioner_id  uuid
)
returns setof timestamptz
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_tz            text;
  v_buffer        integer;
  v_cap_on        boolean;
  v_hours_on      boolean;
  v_is_open       boolean;
  v_open          time;
  v_close         time;
  v_open_min      integer;
  v_close_min     integer;
  v_open_utc      timestamptz;
  v_close_utc     timestamptz;
  v_win_start     timestamptz;
  v_win_end       timestamptz;
  v_res_win_start timestamptz;
  v_m             integer;
  v_cands         timestamptz[] := '{}';
  r               record;
begin
  if p_practitioner_id is null then return; end if;
  if p_duration_minutes is null or p_duration_minutes <= 0 then return; end if;

  select s.timezone, greatest(coalesce(s.buffer_minutes, 0), 0)
    into v_tz, v_buffer
    from public.studios s
   where s.id = p_studio_id;
  if not found then return; end if;

  -- The practitioner must be THIS studio's, active, and a treating role. A
  -- receptionist cannot reach here: it is not a practitioners row.
  if not exists (
    select 1 from public.practitioners p
     where p.id = p_practitioner_id
       and p.studio_id = p_studio_id
       and p.active
       and p.role in ('owner', 'practitioner')
  ) then
    return;
  end if;

  v_cap_on := public.studio_capacity_enabled(p_studio_id);
  -- 0565: the WINDOW follows the practitioner-hours rule; collisions stay on capacity.
  v_hours_on := public.studio_practitioner_hours_on(p_studio_id);

  -- A studio-wide blockout closes the day for everyone.
  if exists (
    select 1 from public.studio_blockouts b
     where b.studio_id = p_studio_id
       and b.starts_on <= p_local_date
       and b.ends_on   >= p_local_date
  ) then
    return;
  end if;

  -- WINDOW. A practitioner-scoped row beats the studio-wide row (0152's
  -- precedence) — but ONLY WHILE CAPACITY IS ON.
  --
  -- THE HAZARD THIS GATE AVOIDS, named by 0170's own validator: a studio that
  -- has EVER had practitioner capacity ON can hold BOTH rows
  -- (studio_availability_default_scope_key is UNIQUE NULLS NOT DISTINCT on
  -- (studio_id, day_of_week, practitioner_id)), and the scoped rows are
  -- RETAINED across a capacity rollback BY DESIGN. Preferring a scoped row
  -- unconditionally would therefore let a stale row from a past capacity-ON
  -- period decide a capacity-OFF studio's public window — the page offering
  -- one window while the command refused every slot in it.
  --
  -- Gating on v_cap_on also makes the capacity-OFF path read EXACTLY what
  -- public_booking_slot_candidates reads (studio-wide rows only), which is what
  -- keeps the two functions in agreement in that mode.
  if v_hours_on then
    select o.is_open, o.open_time, o.close_time
      into v_is_open, v_open, v_close
      from public.studio_availability_overrides o
     where o.studio_id = p_studio_id
       and o.effective_date = p_local_date
       and (o.practitioner_id = p_practitioner_id or o.practitioner_id is null)
     order by (o.practitioner_id is not null) desc
     limit 1;
  else
    select o.is_open, o.open_time, o.close_time
      into v_is_open, v_open, v_close
      from public.studio_availability_overrides o
     where o.studio_id = p_studio_id
       and o.effective_date = p_local_date
       and o.practitioner_id is null
     limit 1;
  end if;
  if not found then
    if v_hours_on then
      select d.is_open, d.open_time, d.close_time
        into v_is_open, v_open, v_close
        from public.studio_availability_default d
       where d.studio_id = p_studio_id
         and d.day_of_week = extract(dow from p_local_date)::integer
         and (d.practitioner_id = p_practitioner_id or d.practitioner_id is null)
       order by (d.practitioner_id is not null) desc
       limit 1;
    else
      select d.is_open, d.open_time, d.close_time
        into v_is_open, v_open, v_close
        from public.studio_availability_default d
       where d.studio_id = p_studio_id
         and d.day_of_week = extract(dow from p_local_date)::integer
         and d.practitioner_id is null
       limit 1;
    end if;
    if not found then return; end if;
  end if;
  if not coalesce(v_is_open, false) or v_open is null or v_close is null then
    return;
  end if;

  -- Truncate to HH:MM first, and apply the SAME truncated value to both the
  -- local-minute walk bounds and the UTC filter bounds (0209's rule).
  v_open      := date_trunc('minute', v_open);
  v_close     := date_trunc('minute', v_close);
  v_open_min  := extract(hour from v_open)::integer * 60 + extract(minute from v_open)::integer;
  v_close_min := extract(hour from v_close)::integer * 60 + extract(minute from v_close)::integer;
  v_open_utc  := public.public_booking_local_to_utc(p_local_date, v_open, v_tz);
  v_close_utc := public.public_booking_local_to_utc(p_local_date, v_close, v_tz);
  v_win_start := public.public_booking_local_to_utc(p_local_date, '00:00'::time, v_tz);
  v_win_end   := v_win_start + interval '36 hours';
  -- One buffer earlier, per 0209/WAIT-v4 PR0: reservations store the ACTUAL
  -- end and the buffer is re-applied below to reach the PROTECTED end.
  v_res_win_start := v_win_start - make_interval(mins => v_buffer);

  -- (A) opening anchor + hourly fallback, walked in LOCAL minutes.
  v_m := v_open_min;
  while v_m + p_duration_minutes <= v_close_min loop
    v_cands := v_cands || date_trunc('milliseconds', public.public_booking_local_to_utc(
      p_local_date, make_time(v_m / 60, v_m % 60, 0), v_tz
    ));
    v_m := v_m + 60;
  end loop;

  -- (B)+(C) conflict-derived anchors, from THIS practitioner's resource scope.
  for r in
    select date_trunc('milliseconds', cr.starts_at) as starts_at,
           date_trunc('milliseconds',
             case when cr.source_kind = 'appointment'
                  then cr.ends_at + make_interval(mins => v_buffer)
                  else cr.ends_at
             end) as protected_end
      from public.studio_calendar_reservations cr
     where cr.studio_id = p_studio_id
       and cr.starts_at < v_win_end
       and cr.ends_at   > v_res_win_start
       and (case
              when not v_cap_on then cr.resource_key = p_studio_id
              else cr.resource_key = p_practitioner_id
            end)
  loop
    v_cands := v_cands || r.protected_end;
    v_cands := v_cands || (r.starts_at - make_interval(mins => p_duration_minutes + v_buffer));
  end loop;

  return query
    select distinct c
      from unnest(v_cands) c
     where c >= v_open_utc
       and c + make_interval(mins => p_duration_minutes) <= v_close_utc
       and not exists (
         select 1
           from public.studio_calendar_reservations cr2
          where cr2.studio_id = p_studio_id
            and cr2.starts_at < v_win_end
            and cr2.ends_at   > v_res_win_start
            and (case
                   when not v_cap_on then cr2.resource_key = p_studio_id
                   else cr2.resource_key = p_practitioner_id
                 end)
            and c < date_trunc('milliseconds',
                      case when cr2.source_kind = 'appointment'
                           then cr2.ends_at + make_interval(mins => v_buffer)
                           else cr2.ends_at end)
            and (c + make_interval(mins => p_duration_minutes + v_buffer))
                  > date_trunc('milliseconds', cr2.starts_at)
       );
end;
$$;

create or replace function public.validate_public_booking_slot_v2(
  p_studio_id       uuid,
  p_practitioner_id uuid,
  p_service_id      uuid,
  p_starts_at       timestamptz,
  p_ends_at         timestamptz
)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_tz          text;
  v_buffer      integer;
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
  v_cap_on      boolean;
  v_hours_on    boolean;
begin
  -- THE SCOPED VALIDATOR REQUIRES A PRACTITIONER. A NULL practitioner is a
  -- legitimate public booking (0170's own note), but it is the LEGACY shape and
  -- its authority is the legacy validator. create_public_appointment_v2 routes
  -- NULL there, so reaching this function without one is a caller error.
  if p_practitioner_id is null then
    return 'invalid_practitioner';
  end if;

  select s.timezone, greatest(coalesce(s.buffer_minutes, 0), 0)
    into v_tz, v_buffer
    from public.studios s
   where s.id = p_studio_id;
  if not found then
    return 'invalid_studio';
  end if;

  -- ONE capacity read, used by BOTH the window source and the conflict scope
  -- below, so the two cannot disagree with each other.
  --
  -- NOT OPTIONAL, and a missing assignment is silent: with v_cap_on left NULL,
  -- `if v_cap_on then` takes the capacity-OFF branch while
  -- `case when not v_cap_on ...` falls through to the practitioner arm — so the
  -- window and the conflict scope would describe DIFFERENT resources, and the
  -- function would still appear to work because the scoped candidate loader
  -- computes its own flag correctly and compensates. The source-contract test
  -- asserts this call exists for exactly that reason.
  v_cap_on := public.studio_capacity_enabled(p_studio_id);
  -- 0565: the WINDOW follows the practitioner-hours rule; collisions stay on capacity.
  v_hours_on := public.studio_practitioner_hours_on(p_studio_id);

  -- A NULL practitioner is legitimate here. Public booking attributes the
  -- appointment to the studio's active owner, but when a studio has no active
  -- owner the pre-0170 route inserted `practitioner_id: null` and SUCCEEDED
  -- (app/book/[slug]/actions.ts used `owner?.id ?? null`, and
  -- appointments_capacity_requires_practitioner permits NULL while
  -- capacity_enabled is false). Refusing here would take public booking down
  -- for such a studio while the page kept offering slots, so the membership and
  -- eligibility checks are skipped rather than failed when there is no
  -- practitioner to check them against.
  if p_practitioner_id is not null then
    if not exists (
      select 1 from public.practitioners pr
       where pr.id = p_practitioner_id
         and pr.studio_id = p_studio_id
         and pr.active = true
    ) then
      return 'invalid_practitioner';
    end if;

    -- Service eligibility is enforced only when the service HAS an eligibility
    -- list. A studio that has never configured `service_practitioners` keeps
    -- working; one that has (Willow does) has it honoured in both capacity modes.
    if p_service_id is not null
       and exists (
         select 1 from public.service_practitioners sp
          where sp.service_id = p_service_id
       )
       and not exists (
         select 1 from public.service_practitioners sp
          where sp.service_id = p_service_id
            and sp.practitioner_id = p_practitioner_id
       )
    then
      return 'not_eligible';
    end if;
  end if;

  -- Defensive: the command always passes ends_at > starts_at, but this function
  -- is independently grantable and its contract says it never raises. A
  -- non-positive interval would otherwise reach make_interval(mins => negative)
  -- in the membership check and raise 22000.
  if p_starts_at is null or p_ends_at is null or p_ends_at <= p_starts_at then
    return 'invalid_time';
  end if;

  -- EXACT MILLISECOND PRECISION IS REQUIRED — sub-millisecond input is REJECTED,
  -- not truncated.
  --
  -- Public booking is a browser surface and a JS ISO timestamp is always
  -- millisecond-precise, so there is no legitimate microsecond input here.
  -- Truncating for the comparison alone would let a direct service-role caller
  -- match a legitimate candidate with a value that is NOT that candidate — and
  -- this function is independently grantable, so it must not claim a
  -- sub-millisecond interval is a valid public interval.
  if p_starts_at is distinct from date_trunc('milliseconds', p_starts_at)
     or p_ends_at is distinct from date_trunc('milliseconds', p_ends_at)
  then
    return 'invalid_time';
  end if;

  -- UTC -> local wall clock. This direction only (see header note 2).
  v_local_start := p_starts_at at time zone v_tz;
  v_local_end   := p_ends_at   at time zone v_tz;
  v_local_date  := v_local_start::date;
  v_end_date    := v_local_end::date;
  v_dow         := extract(dow from v_local_start)::int;
  v_start_time  := v_local_start::time;
  v_end_time    := v_local_end::time;

  -- Full-day blockout. Studio-wide by schema (studio_blockouts has no
  -- practitioner_id) and never bypassable on the public surface.
  if exists (
    select 1 from public.studio_blockouts b
     where b.studio_id = p_studio_id
       and b.starts_on <= v_local_date
       and b.ends_on   >= v_local_date
  ) then
    return 'studio_closed';
  end if;

  -- Working-hours window: a date-specific override beats the weekly default.
  --
  -- STUDIO-WIDE ROWS ONLY (`practitioner_id is null`). This deliberately does
  -- NOT copy the shared validator's practitioner-beats-studio-wide precedence
  -- (0152:322-352). The public slot loader is unconditionally capacity-OFF and
  -- reads studio-wide rows only — getStudioWideOverrideDaySafe /
  -- getStudioWideDaySafe both filter `.is("practitioner_id", null)`
  -- (lib/booking/studio-wide-availability.ts:110,136).
  --
  -- Preferring a scoped row here would break real bookings: a studio that has
  -- ever had practitioner capacity ON can hold BOTH rows
  -- (studio_availability_default_scope_key is UNIQUE NULLS NOT DISTINCT on
  -- (studio_id, day_of_week, practitioner_id)), and those scoped rows are
  -- RETAINED across a capacity rollback by design. The page would offer the
  -- studio-wide window while the command refused every slot in it, forever.
  -- The readiness gate below uses the same studio-wide form, so both halves of
  -- this migration agree.
  -- WINDOW — CHANGE 2 of 3. A practitioner-scoped row beats the studio-wide
  -- row (0152's precedence), but ONLY WHILE CAPACITY IS ON.
  --
  -- 0170's validator reads studio-wide rows ONLY and explains why: a studio
  -- that has ever had capacity ON can hold BOTH rows
  -- (studio_availability_default_scope_key is UNIQUE NULLS NOT DISTINCT), and
  -- the scoped rows are RETAINED ACROSS A CAPACITY ROLLBACK BY DESIGN.
  -- Preferring one unconditionally lets a stale row from a past capacity-ON
  -- period decide a capacity-OFF studio's public window, so "the page would
  -- offer the studio-wide window while the command refused every slot in it,
  -- forever". The gate is what makes a scoped preference safe rather than that
  -- hazard, and it is the same gate 0219 carries.
  v_found := false;
  if v_hours_on then
    select o.is_open, o.open_time, o.close_time
      into v_is_open, v_open, v_close
      from public.studio_availability_overrides o
     where o.studio_id = p_studio_id
       and o.effective_date = v_local_date
       and (o.practitioner_id = p_practitioner_id or o.practitioner_id is null)
     order by (o.practitioner_id is not null) desc
     limit 1;
  else
    select o.is_open, o.open_time, o.close_time
      into v_is_open, v_open, v_close
      from public.studio_availability_overrides o
     where o.studio_id = p_studio_id
       and o.effective_date = v_local_date
       and o.practitioner_id is null
     limit 1;
  end if;
  if found then v_found := true; end if;

  if not v_found then
    if v_hours_on then
      select d.is_open, d.open_time, d.close_time
        into v_is_open, v_open, v_close
        from public.studio_availability_default d
       where d.studio_id = p_studio_id
         and d.day_of_week = v_dow
         and (d.practitioner_id = p_practitioner_id or d.practitioner_id is null)
       order by (d.practitioner_id is not null) desc
       limit 1;
    else
      select d.is_open, d.open_time, d.close_time
        into v_is_open, v_open, v_close
        from public.studio_availability_default d
       where d.studio_id = p_studio_id
         and d.day_of_week = v_dow
         and d.practitioner_id is null
       limit 1;
    end if;
    if found then v_found := true; end if;
  end if;

  if not v_found or not coalesce(v_is_open, false) or v_open is null or v_close is null then
    return 'studio_closed';
  end if;

  -- A booking may not straddle local midnight.
  if v_end_date <> v_local_date then
    return 'outside_availability';
  end if;

  -- NOTE: the SERVICE end, not the buffered end (see header note 3).
  -- Same HH:MM truncation as the candidate generator (see its note): the window
  -- comparison must not be sensitive to seconds the loader never sees.
  v_open  := date_trunc('minute', v_open);
  v_close := date_trunc('minute', v_close);
  if v_start_time < v_open or v_end_time > v_close then
    return 'outside_availability';
  end if;

  -- Collisions, read from the same shadow rows the loader reads, filtered by
  -- studio_id to match it exactly (see header note 4). The candidate's own
  -- protected interval carries the trailing buffer, as in slots.ts:332-335;
  -- the conflict's protected end is source-aware.
  -- MILLISECOND DOMAIN on BOTH sides. Normalising only the membership equality
  -- while leaving this filter in Postgres's microsecond domain reintroduced the
  -- very mismatch it was meant to close: a reservation ending .456789 made the
  -- millisecond-normalised candidate .456 overlap it by 789 microseconds, so a
  -- slot the page offered came back 'time_unavailable'.
  if exists (
    select 1
      from public.studio_calendar_reservations r
     where r.studio_id = p_studio_id
       -- CHANGE 1 of 3. 0170's filter is `studio_id` only, deliberately, "to
       -- match [the loader] exactly" while that loader is studio-wide. 0219
       -- made a practitioner-scoped loader, so this validator must move with
       -- it or the page and the command disagree — which is the very failure
       -- 0170's comment was guarding against, just in the other direction.
       -- Predicate copied from find_scoped_calendar_conflict (0139:124-130):
       -- studio-wide when capacity is off, the named practitioner's key when on.
       --
       -- A TRAP, found while mutation-testing this change. Writing
       -- `resource_key = p_studio_id` under capacity-ON looks like a scoped
       -- predicate and is in fact VACUOUS: when capacity is on, NO reservation
       -- is keyed to the studio, so the filter matches nothing and this whole
       -- conflict check FAILS OPEN. The booking is then refused only by the
       -- membership gate below. Both arms of the case must therefore name the
       -- resource that actually holds the rows in that mode — which is the
       -- studio when capacity is off, and the practitioner when it is on.
       and (case
              when not v_cap_on then r.resource_key = p_studio_id
              else r.resource_key = p_practitioner_id
            end)
       and tstzrange(
             date_trunc('milliseconds', p_starts_at),
             date_trunc('milliseconds', p_ends_at) + make_interval(mins => v_buffer),
             '[)'
           )
           && tstzrange(
             date_trunc('milliseconds', r.starts_at),
             date_trunc('milliseconds',
               case when r.source_kind = 'appointment'
                    then r.ends_at + make_interval(mins => v_buffer)
                    else r.ends_at
               end),
             '[)'
           )
  ) then
    return 'time_unavailable';
  end if;

  -- EXACT PUBLIC-SLOT MEMBERSHIP (see header rule 1). Everything above proves
  -- the interval is legal; this proves it is one the public page would actually
  -- OFFER. Without it a direct service-role call could book 10:17 on an open,
  -- conflict-free day. Millisecond precision, under the caller's studio lock.
  if not exists (
    select 1
      -- CHANGE 3 of 3. The membership gate is what makes "it is a slot the
      -- page would actually OFFER" true, so it must read the SAME candidate
      -- set the page read. For a chosen practitioner that is 0219's scoped
      -- loader, not the studio-wide one; pointing it at the studio-wide set
      -- would refuse every parallel slot the page correctly offered.
      from public.public_booking_slot_candidates_for_practitioner(
             p_studio_id,
             v_local_date,
             (extract(epoch from (p_ends_at - p_starts_at)) / 60)::integer,
             p_practitioner_id
           ) c
     -- Both sides are already in the millisecond domain: the candidates are
     -- generated normalised, and p_starts_at was REJECTED above if it carried a
     -- sub-millisecond remainder. A plain equality is therefore exact — this is
     -- deliberately NOT a truncating comparison, because truncating here while
     -- persisting the raw value elsewhere is precisely the gap that let a
     -- microsecond-bearing input match a candidate it was not equal to.
     where c = p_starts_at
  ) then
    return 'not_a_public_slot';
  end if;

  return 'ok';
end;
$$;

create or replace function public.guard_availability_practitioner_scope()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  if new.practitioner_id is not null then
    if not public.studio_practitioner_hours_on(new.studio_id) then
      raise exception
        'per-practitioner availability requires practitioner hours (or capacity) to be enabled for this studio'
        using errcode = '42501';
    end if;
    -- Reject an INACTIVE target. Same-studio is left to the composite FK
    -- (23503), so this guard does not shadow that check; here we only add the
    -- flag + active gates the FK cannot express.
    if not exists (
      select 1 from public.practitioners p
      where p.id = new.practitioner_id and p.active = true
    ) then
      raise exception 'practitioner is not active'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;

create or replace function public.validate_schedule_scope(
  p_studio_id             uuid,
  p_scope_practitioner_id uuid
) returns text
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  if p_scope_practitioner_id is null then
    return 'ok';
  end if;
  if not public.studio_practitioner_hours_on(p_studio_id) then
    return 'capacity_disabled';
  end if;
  if not exists (
    select 1 from public.practitioners pr
     where pr.id = p_scope_practitioner_id and pr.studio_id = p_studio_id and pr.active = true
  ) then
    return 'invalid_practitioner';
  end if;
  return 'ok';
end;
$$;


create or replace function public.validate_public_reschedule_slot(
  p_studio_id               uuid,
  p_practitioner_id         uuid,
  p_service_id              uuid,
  p_starts_at               timestamptz,
  p_ends_at                 timestamptz,
  p_original_appointment_id uuid
)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_tz          text;
  v_buffer      integer;
  v_cap_flag    boolean;
  v_cap_on      boolean;
  v_hours_on    boolean;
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
  select s.timezone,
         greatest(coalesce(s.buffer_minutes, 0), 0),
         coalesce(s.practitioner_capacity_enabled, false)
    into v_tz, v_buffer, v_cap_flag
    from public.studios s
   where s.id = p_studio_id;
  if not found then
    return 'invalid_studio';
  end if;

  v_cap_on := v_cap_flag and p_practitioner_id is not null;
  -- 0565: the WINDOW follows the practitioner-hours rule; validity,
  -- eligibility and the collision resource stay on capacity.
  v_hours_on := public.studio_practitioner_hours_on(p_studio_id) and p_practitioner_id is not null;

  -- PRACTITIONER MEMBERSHIP + SERVICE ELIGIBILITY ARE CAPACITY-ON ONLY.
  --
  -- This gate is `if v_cap_on`, NOT `if p_practitioner_id is not null`, and the
  -- difference is load-bearing. 0170's booking validator uses the non-null form
  -- and is correct there, because public BOOKING is unconditionally capacity-OFF
  -- and passes the practitioner purely as an attribution hint. Public RESCHEDULE
  -- preserves a HISTORICAL assignment, so the non-null form breaks parity:
  --
  --   * the TypeScript loader computes capacityOn = studio flag AND non-null
  --     practitioner (lib/booking/slots.ts:137-140). With the flag OFF it
  --     generates slots from STUDIO-WIDE availability and STUDIO-WIDE
  --     reservations, and never consults practitioner activity or
  --     service_practitioners at all;
  --   * so at a capacity-OFF studio whose original was booked with a
  --     practitioner who has since been deactivated — or who has since been
  --     dropped from that service's eligibility list — the page would happily
  --     offer replacement slots while this validator refused EVERY one of them
  --     as invalid_practitioner / not_eligible. Public rescheduling would be
  --     permanently broken for that client, unsatisfiable by any choice they
  --     could make, and the refusal would name a condition they cannot fix.
  --
  -- THE CONTRACT, stated once and enforced identically here and in the command:
  --
  --   CAPACITY OFF — preserve appointments.practitioner_id exactly as booked,
  --     whether that is an active practitioner, an INACTIVE historical
  --     practitioner, or NULL. Never reassign. Current roster state and current
  --     service eligibility are NOT conditions of a self-service reschedule,
  --     because they are not conditions of the slots being offered either. The
  --     appointment keeps the person it was booked with; a studio that wants to
  --     move it to somebody else does that from the practitioner UI.
  --
  --   CAPACITY ON — the preserved practitioner is load-bearing (it selects the
  --     availability rows and the resource_key timeline, and
  --     appointments_capacity_requires_practitioner makes it mandatory on a
  --     confirmed row), so it must still belong to the studio, still be active,
  --     and still satisfy service eligibility where a list exists. Otherwise
  --     refuse. Never choose a different practitioner.
  if v_cap_on then
    if not exists (
      select 1 from public.practitioners pr
       where pr.id = p_practitioner_id
         and pr.studio_id = p_studio_id
         and pr.active = true
    ) then
      return 'invalid_practitioner';
    end if;

    -- Eligibility is enforced only when the service HAS a list, so a studio that
    -- never configured service_practitioners is unaffected.
    if p_service_id is not null
       and exists (
         select 1 from public.service_practitioners sp
          where sp.service_id = p_service_id
       )
       and not exists (
         select 1 from public.service_practitioners sp
          where sp.service_id = p_service_id
            and sp.practitioner_id = p_practitioner_id
       )
    then
      return 'not_eligible';
    end if;
  end if;

  if p_starts_at is null or p_ends_at is null or p_ends_at <= p_starts_at then
    return 'invalid_time';
  end if;

  -- Sub-millisecond input is REJECTED, never truncated (0170's fourth
  -- amendment: validating a truncated value while persisting the raw one is two
  -- precision domains).
  if p_starts_at is distinct from date_trunc('milliseconds', p_starts_at)
     or p_ends_at is distinct from date_trunc('milliseconds', p_ends_at)
  then
    return 'invalid_time';
  end if;

  -- UTC -> local wall clock. This direction only; it is unambiguous.
  v_local_start := p_starts_at at time zone v_tz;
  v_local_end   := p_ends_at   at time zone v_tz;
  v_local_date  := v_local_start::date;
  v_end_date    := v_local_end::date;
  v_dow         := extract(dow from v_local_start)::int;
  v_start_time  := v_local_start::time;
  v_end_time    := v_local_end::time;

  -- Full-day blockout. studio_blockouts has no practitioner_id, so this is
  -- studio-wide in both capacity modes, exactly as the loader treats it.
  if exists (
    select 1 from public.studio_blockouts b
     where b.studio_id = p_studio_id
       and b.starts_on <= v_local_date
       and b.ends_on   >= v_local_date
  ) then
    return 'studio_closed';
  end if;

  -- Working-hours window, resolved with the loader's FOUR-PROBE precedence:
  -- practitioner override, studio-wide override, practitioner default,
  -- studio-wide default (lib/booking/slots.ts:168-229). A studio-wide OVERRIDE
  -- beats a practitioner-scoped DEFAULT, which is why this is ordered by level
  -- first and by scope second — the same order the candidate generator uses, so
  -- the two halves of this migration cannot disagree.
  v_found := false;
  if v_hours_on then
    select o.is_open, o.open_time, o.close_time
      into v_is_open, v_open, v_close
      from public.studio_availability_overrides o
     where o.studio_id = p_studio_id
       and o.effective_date = v_local_date
       and o.practitioner_id = p_practitioner_id
     limit 1;
    if found then v_found := true; end if;
  end if;
  if not v_found then
    select o.is_open, o.open_time, o.close_time
      into v_is_open, v_open, v_close
      from public.studio_availability_overrides o
     where o.studio_id = p_studio_id
       and o.effective_date = v_local_date
       and o.practitioner_id is null
     limit 1;
    if found then v_found := true; end if;
  end if;
  if not v_found and v_hours_on then
    select d.is_open, d.open_time, d.close_time
      into v_is_open, v_open, v_close
      from public.studio_availability_default d
     where d.studio_id = p_studio_id
       and d.day_of_week = v_dow
       and d.practitioner_id = p_practitioner_id
     limit 1;
    if found then v_found := true; end if;
  end if;
  if not v_found then
    select d.is_open, d.open_time, d.close_time
      into v_is_open, v_open, v_close
      from public.studio_availability_default d
     where d.studio_id = p_studio_id
       and d.day_of_week = v_dow
       and d.practitioner_id is null
     limit 1;
    if found then v_found := true; end if;
  end if;

  if not v_found or not coalesce(v_is_open, false) or v_open is null or v_close is null then
    return 'studio_closed';
  end if;

  -- A booking may not straddle local midnight.
  if v_end_date <> v_local_date then
    return 'outside_availability';
  end if;

  -- The SERVICE end, not the buffered end; same HH:MM truncation the candidate
  -- generator applies to both its walk bounds and its UTC bounds.
  v_open  := date_trunc('minute', v_open);
  v_close := date_trunc('minute', v_close);
  if v_start_time < v_open or v_end_time > v_close then
    return 'outside_availability';
  end if;

  -- Collisions, read from the same shadow rows the RESCHEDULE loader reads:
  -- filtered by resource_key when capacity is ON and by studio_id when it is
  -- OFF, and with the original appointment's OWN reservation excluded. The
  -- candidate's protected interval carries the trailing buffer; the conflict's
  -- protected end is source-aware. Millisecond domain on BOTH sides.
  if exists (
    select 1
      from public.studio_calendar_reservations r
     where (
             case when v_cap_on
                  then r.resource_key = p_practitioner_id
                  else r.studio_id    = p_studio_id
             end
           )
       and not (r.source_kind = 'appointment'
                and p_original_appointment_id is not null
                and r.source_id = p_original_appointment_id)
       and tstzrange(
             date_trunc('milliseconds', p_starts_at),
             date_trunc('milliseconds', p_ends_at) + make_interval(mins => v_buffer),
             '[)'
           )
           && tstzrange(
             date_trunc('milliseconds', r.starts_at),
             date_trunc('milliseconds',
               case when r.source_kind = 'appointment'
                    then r.ends_at + make_interval(mins => v_buffer)
                    else r.ends_at
               end),
             '[)'
           )
  ) then
    return 'time_unavailable';
  end if;

  -- EXACT REPLACEMENT-SLOT MEMBERSHIP. Everything above proves the interval is
  -- legal; this proves it is one the reschedule page would actually OFFER.
  -- Both sides are already millisecond-normalised, so this is an exact equality
  -- and deliberately not a truncating comparison.
  if not exists (
    select 1
      from public.public_reschedule_slot_candidates(
             p_studio_id,
             v_local_date,
             (extract(epoch from (p_ends_at - p_starts_at)) / 60)::integer,
             p_original_appointment_id,
             p_practitioner_id
           ) c
     where c = p_starts_at
  ) then
    return 'not_a_public_slot';
  end if;

  return 'ok';
end;
$$;


create or replace function public.public_reschedule_slot_candidates(
  p_studio_id               uuid,
  p_local_date              date,
  p_duration_minutes        integer,
  p_original_appointment_id uuid,
  p_practitioner_id         uuid
)
returns setof timestamptz
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_tz        text;
  v_buffer    integer;
  v_cap_flag  boolean;
  v_cap_on    boolean;
  v_hours_on  boolean;
  v_is_open   boolean;
  v_open      time;
  v_close     time;
  v_open_min  integer;
  v_close_min integer;
  v_open_utc  timestamptz;
  v_close_utc timestamptz;
  v_win_start timestamptz;
  v_win_end   timestamptz;
  v_res_win_start timestamptz;
  v_m         integer;
  v_cands     timestamptz[] := '{}';
  v_found     boolean;
  r           record;
begin
  select s.timezone,
         greatest(coalesce(s.buffer_minutes, 0), 0),
         coalesce(s.practitioner_capacity_enabled, false)
    into v_tz, v_buffer, v_cap_flag
    from public.studios s
   where s.id = p_studio_id;
  if not found then return; end if;
  if p_duration_minutes is null or p_duration_minutes <= 0 then return; end if;

  -- `capacityOn` exactly as lib/booking/slots.ts:137-140 computes it: the studio
  -- flag AND an explicit practitioner. Either alone is the studio-wide branch.
  v_cap_on := v_cap_flag and p_practitioner_id is not null;
  -- 0565: the WINDOW follows the practitioner-hours rule; the collision
  -- resource stays on capacity.
  v_hours_on := public.studio_practitioner_hours_on(p_studio_id) and p_practitioner_id is not null;

  -- Window: a date override beats the weekly default. When capacity is ON a
  -- practitioner-scoped row beats the studio-wide one AT EACH LEVEL — the
  -- loader probes practitioner-override, then studio-wide override, and only if
  -- neither exists falls through to the defaults in the same order
  -- (slots.ts:168-215). A studio-wide OVERRIDE therefore beats a
  -- practitioner-scoped DEFAULT, which is why this is two ordered probes per
  -- level and not one combined ordering.
  v_found := false;
  if v_hours_on then
    select o.is_open, o.open_time, o.close_time
      into v_is_open, v_open, v_close
      from public.studio_availability_overrides o
     where o.studio_id = p_studio_id
       and o.effective_date = p_local_date
       and o.practitioner_id = p_practitioner_id
     limit 1;
    if found then v_found := true; end if;
  end if;
  if not v_found then
    select o.is_open, o.open_time, o.close_time
      into v_is_open, v_open, v_close
      from public.studio_availability_overrides o
     where o.studio_id = p_studio_id
       and o.effective_date = p_local_date
       and o.practitioner_id is null
     limit 1;
    if found then v_found := true; end if;
  end if;
  if not v_found and v_hours_on then
    select d.is_open, d.open_time, d.close_time
      into v_is_open, v_open, v_close
      from public.studio_availability_default d
     where d.studio_id = p_studio_id
       and d.day_of_week = extract(dow from p_local_date)::integer
       and d.practitioner_id = p_practitioner_id
     limit 1;
    if found then v_found := true; end if;
  end if;
  if not v_found then
    select d.is_open, d.open_time, d.close_time
      into v_is_open, v_open, v_close
      from public.studio_availability_default d
     where d.studio_id = p_studio_id
       and d.day_of_week = extract(dow from p_local_date)::integer
       and d.practitioner_id is null
     limit 1;
    if found then v_found := true; end if;
  end if;
  if not v_found then return; end if;

  if not coalesce(v_is_open, false) or v_open is null or v_close is null then
    return;
  end if;

  -- A full-day blockout suppresses the entire day (slots.ts:147-155 returns []).
  -- studio_blockouts has no practitioner_id, so this is studio-wide in both
  -- capacity modes, exactly as the loader treats it.
  if exists (
    select 1 from public.studio_blockouts b
     where b.studio_id = p_studio_id
       and b.starts_on <= p_local_date
       and b.ends_on   >= p_local_date
  ) then
    return;
  end if;

  -- TRUNCATE TO HH:MM FIRST, on BOTH the local-minute walk bounds and the UTC
  -- filter bounds (see 0170's note: deriving them from different precisions is
  -- how a close_time of 17:00:45 admitted a start the page never offered).
  v_open      := date_trunc('minute', v_open);
  v_close     := date_trunc('minute', v_close);
  v_open_min  := extract(hour from v_open)::integer * 60 + extract(minute from v_open)::integer;
  v_close_min := extract(hour from v_close)::integer * 60 + extract(minute from v_close)::integer;
  v_open_utc  := public.public_booking_local_to_utc(p_local_date, v_open, v_tz);
  v_close_utc := public.public_booking_local_to_utc(p_local_date, v_close, v_tz);
  v_win_start := public.public_booking_local_to_utc(p_local_date, '00:00'::time, v_tz);
  v_win_end   := v_win_start + interval '36 hours';

  -- WAIT-v4 PR0. The reservation read opens ONE BUFFER EARLIER than the
  -- day, because `studio_calendar_reservations` stores an appointment's
  -- ACTUAL end and this function re-applies the buffer below to reach its
  -- PROTECTED end. Filtering on the actual end dropped exactly the row
  -- whose protected end reaches into the window: a 23:50 appointment under
  -- a 30-minute buffer is protected to 00:20, but `ends_at > v_win_start`
  -- is false, so local midnight was OFFERED while validate_* and 0152's
  -- enforce_appointment_buffer both REFUSED it. Reachable only by a studio
  -- whose open time falls within `buffer` minutes of local midnight.
  --
  -- v_win_end is deliberately untouched: only the lower bound was wrong.
  -- A non-appointment reservation newly admitted by this bound is
  -- protected to its RAW end, which is at or before v_win_start, so it
  -- cannot overlap anything inside the window.
  v_res_win_start := v_win_start - make_interval(mins => v_buffer);

  -- (A) opening anchor + hourly fallback, walked in LOCAL minutes.
  --     FALLBACK_GRANULARITY_MINUTES = 60 (lib/booking/slots.ts:115).
  v_m := v_open_min;
  while v_m + p_duration_minutes <= v_close_min loop
    v_cands := v_cands || date_trunc('milliseconds', public.public_booking_local_to_utc(
      p_local_date, make_time(v_m / 60, v_m % 60, 0), v_tz
    ));
    v_m := v_m + 60;
  end loop;

  -- (B) each conflict's SOURCE-AWARE protected end, and
  -- (C) conflict.starts_at - duration - buffer, the backward-packed anchor.
  --     Boundaries are millisecond-normalised BEFORE any arithmetic so both
  --     engines compare in one precision domain.
  for r in
    select date_trunc('milliseconds', cr.starts_at) as starts_at,
           date_trunc('milliseconds',
             case when cr.source_kind = 'appointment'
                  then cr.ends_at + make_interval(mins => v_buffer)
                  else cr.ends_at
             end) as protected_end
      from public.studio_calendar_reservations cr
     where (
             case when v_cap_on
                  then cr.resource_key = p_practitioner_id
                  else cr.studio_id    = p_studio_id
             end
           )
       and cr.starts_at < v_win_end
       and cr.ends_at   > v_res_win_start
       -- THE ORIGINAL'S OWN RESERVATION IS NOT A CONFLICT AGAINST ITSELF.
       -- (source_kind, source_id) is unique, so this drops exactly one row.
       and not (cr.source_kind = 'appointment'
                and p_original_appointment_id is not null
                and cr.source_id = p_original_appointment_id)
  loop
    v_cands := v_cands || r.protected_end;
    v_cands := v_cands || (r.starts_at - make_interval(mins => p_duration_minutes + v_buffer));
  end loop;

  return query
    select distinct c
      from unnest(v_cands) c
     where c >= v_open_utc
       and c + make_interval(mins => p_duration_minutes) <= v_close_utc
       and not exists (
         select 1
           from public.studio_calendar_reservations cr2
          where (
                  case when v_cap_on
                       then cr2.resource_key = p_practitioner_id
                       else cr2.studio_id    = p_studio_id
                  end
                )
            and cr2.starts_at < v_win_end
            and cr2.ends_at   > v_res_win_start
            and not (cr2.source_kind = 'appointment'
                     and p_original_appointment_id is not null
                     and cr2.source_id = p_original_appointment_id)
            and c < date_trunc('milliseconds',
                      case when cr2.source_kind = 'appointment'
                           then cr2.ends_at + make_interval(mins => v_buffer)
                           else cr2.ends_at end)
            and (c + make_interval(mins => p_duration_minutes + v_buffer))
                  > date_trunc('milliseconds', cr2.starts_at)
       );
end;
$$;


do $$
declare fn text;
begin
  for fn in
    select unnest(array[
      'public.studio_practitioner_hours_on(uuid)',
      'public.set_practitioner_hours_enabled(uuid, uuid, boolean)',
      'public.validate_appointment_availability(uuid, uuid, uuid, timestamptz, timestamptz, uuid, boolean)',
      'public.validate_schedule_scope(uuid, uuid)',
      'public.public_booking_slot_candidates_for_practitioner(uuid, date, integer, uuid)',
      'public.validate_public_booking_slot_v2(uuid, uuid, uuid, timestamptz, timestamptz)',
      'public.validate_public_reschedule_slot(uuid, uuid, uuid, timestamptz, timestamptz, uuid)',
      'public.public_reschedule_slot_candidates(uuid, date, integer, uuid, uuid)'
    ])
  loop
    execute format('revoke execute on function %s from public', fn);
    execute format('revoke execute on function %s from anon', fn);
    execute format('revoke execute on function %s from authenticated', fn);
    execute format('grant execute on function %s to service_role', fn);
  end loop;
end $$;

commit;
