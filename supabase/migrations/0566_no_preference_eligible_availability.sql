-- ===========================================================================
-- 0566 -- HON-146: "No preference" offers a time only when an eligible
-- practitioner can take it (capacity-off studios).
-- (Rebuilt from the never-applied 0421 of #1994; none of the functions it
-- redefines changed since.)
-- ORDER: apply this BEFORE the application change ships
-- ===========================================================================
-- WHY. Sam, 5 Dec: on a studio without capacity mode, a client who picks "No
-- preference" was offered every free time inside the studio's hours, even when
-- every practitioner who offers the service was off (0565 individual hours and
-- days off) or the time could not hold the whole service for any of them.
--
-- WHAT.
--   1. validate_public_booking_slot (0170), the one availability authority of
--      every No-preference booking (create_public_appointment, and through it
--      create_public_appointment_for_new_client; create_public_appointment_v2
--      and _for_new_client_v2 with no practitioner while capacity booking is
--      off), is carried VERBATIM except the lines marked 0566: on a capacity-off
--      studio it also requires resolve_public_any_available_practitioner (0222)
--      to find someone, else 'time_unavailable'. That is the submit-time check.
--   2. public_no_preference_slot_candidates(studio, service, dates[], duration):
--      the times the public page offers for No preference, for many dates in one
--      call. On a capacity-off studio: the studio's public candidates (0209)
--      that are also a candidate (0565) of at least one practitioner the
--      resolver would consider. A DB test proves this equals what the command
--      accepts, at every quarter hour. Capacity on: the studio's candidates,
--      as today. service_role only.
--   3. ASSIGNMENT (Sam, 5 Dec: "assign 'No preference' bookings to an eligible
--      practitioner who can actually take the full service"). On a capacity-off
--      studio create_public_appointment (0170) and create_public_appointment_v2
--      (0416, no practitioner chosen) assign the resolver's pick (0222: 7-day
--      load, then the oldest last public assignment) under the studio lock, in
--      the same transaction as the check in 1., and stamp its
--      last_public_assignment_at. Nobody: 'time_unavailable', never the owner by
--      default. Both carried verbatim except the lines marked 0566.
--      create_public_appointment_for_new_client (0228), its v2 (0416) and the
--      waitlist command (0195) call these, so they follow.
-- With individual hours off every eligible practitioner has the studio's
-- hours, so availability changes only for a service nobody active and eligible
-- can take. A studio whose only practitioner is the owner is assigned the owner,
-- as before. Capacity-on studios are unchanged.
-- HOLDS (0470) follow without being redefined: a No-preference hold on a
-- capacity-off studio is checked by validate_public_booking_slot (1.), and
-- confirm_public_booking_hold books it through create_public_appointment_v2
-- with no practitioner, which assigns as in 3.
-- ===========================================================================
begin;

set local lock_timeout = '5s';

create or replace function public.validate_public_booking_slot(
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
  v_capacity    boolean; -- 0566
begin
  select s.timezone, greatest(coalesce(s.buffer_minutes, 0), 0),
         coalesce(s.practitioner_capacity_enabled, false) -- 0566
    into v_tz, v_buffer, v_capacity                        -- 0566
    from public.studios s
   where s.id = p_studio_id;
  if not found then
    return 'invalid_studio';
  end if;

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
  v_found := false;
  select o.is_open, o.open_time, o.close_time
    into v_is_open, v_open, v_close
    from public.studio_availability_overrides o
   where o.studio_id = p_studio_id
     and o.effective_date = v_local_date
     and o.practitioner_id is null
   limit 1;
  if found then v_found := true; end if;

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
      from public.public_booking_slot_candidates(
             p_studio_id,
             v_local_date,
             (extract(epoch from (p_ends_at - p_starts_at)) / 60)::integer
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

  -- 0566 (HON-146): on a capacity-off studio a time is bookable only if at
  -- least one ELIGIBLE practitioner can take the whole service then: the
  -- any-available resolver's rule (0222), whose per-practitioner check is
  -- validate_public_booking_slot_v2 (their effective window, 0565, and the
  -- studio-wide reservations). Capacity-on studios are unchanged.
  if not v_capacity
     and public.resolve_public_any_available_practitioner(
           p_studio_id, p_service_id, p_starts_at, p_ends_at
         ) is null
  then
    return 'time_unavailable';
  end if;

  return 'ok';
end;
$$;


create or replace function public.public_no_preference_slot_candidates(
  p_studio_id        uuid,
  p_service_id       uuid,
  p_local_dates      date[],
  p_duration_minutes integer
)
returns table (local_date date, starts_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_capacity boolean;
begin
  select coalesce(s.practitioner_capacity_enabled, false)
    into v_capacity
    from public.studios s
   where s.id = p_studio_id;
  if not found or p_duration_minutes is null or p_duration_minutes <= 0 then
    return;
  end if;

  if v_capacity then
    return query
      select d.d, c.c
        from unnest(p_local_dates) as d(d)
        cross join lateral public.public_booking_slot_candidates(
          p_studio_id, d.d, p_duration_minutes
        ) as c(c)
       order by 1, 2;
    return;
  end if;

  -- One candidate list per (date, eligible practitioner), not one resolver call
  -- per (time, practitioner): a "Next available" scan covers many dates. The
  -- eligible set is resolve_public_any_available_practitioner's (0222), and a
  -- practitioner's candidates are exactly the times validate_public_booking_slot_v2
  -- accepts for them; tests/db/no-preference-availability.db.test.ts proves the
  -- result equals what the booking command accepts, at every quarter hour.
  return query
    with eligible as (
      select pr.id
        from public.practitioners pr
       where pr.studio_id = p_studio_id
         and pr.active = true
         and pr.role in ('owner', 'practitioner')
         and (
           not exists (
             select 1 from public.service_practitioners sp
              where sp.service_id = p_service_id
           )
           or exists (
             select 1 from public.service_practitioners sp
              where sp.service_id = p_service_id
                and sp.practitioner_id = pr.id
           )
         )
    ),
    dates as (
      select distinct d.d from unnest(p_local_dates) as d(d) where d.d is not null
    ),
    someone as (
      select distinct dt.d, pc.c
        from dates dt
        cross join eligible e
        cross join lateral public.public_booking_slot_candidates_for_practitioner(
          p_studio_id, dt.d, p_duration_minutes, e.id
        ) as pc(c)
    )
    select dt.d, c.c
      from dates dt
      cross join lateral public.public_booking_slot_candidates(
        p_studio_id, dt.d, p_duration_minutes
      ) as c(c)
      join someone so on so.d = dt.d and so.c = c.c
     order by 1, 2;
end;
$$;

comment on function public.public_no_preference_slot_candidates(uuid, uuid, date[], integer) is
  'HON-146 (0566): the times "No preference" offers on each local date: the studio''s public candidates that, on a capacity-off studio, at least one eligible practitioner can take (resolve_public_any_available_practitioner). service_role only.';

revoke execute on function public.public_no_preference_slot_candidates(uuid, uuid, date[], integer) from public;
revoke execute on function public.public_no_preference_slot_candidates(uuid, uuid, date[], integer) from anon;
revoke execute on function public.public_no_preference_slot_candidates(uuid, uuid, date[], integer) from authenticated;
revoke execute on function public.public_no_preference_slot_candidates(uuid, uuid, date[], integer) from service_role;
grant execute on function public.public_no_preference_slot_candidates(uuid, uuid, date[], integer) to service_role;

-- Re-asserted for the redefined validator (unchanged from 0170).
revoke execute on function public.validate_public_booking_slot(uuid, uuid, uuid, timestamptz, timestamptz) from public;
revoke execute on function public.validate_public_booking_slot(uuid, uuid, uuid, timestamptz, timestamptz) from anon;
revoke execute on function public.validate_public_booking_slot(uuid, uuid, uuid, timestamptz, timestamptz) from authenticated;
revoke execute on function public.validate_public_booking_slot(uuid, uuid, uuid, timestamptz, timestamptz) from service_role;
grant execute on function public.validate_public_booking_slot(uuid, uuid, uuid, timestamptz, timestamptz) to service_role;

-- ---------------------------------------------------------------------------
-- The two No-preference commands: 0170's and 0416's bodies VERBATIM except
-- the lines marked 0566 (the assignment step and the rotation stamp).
-- ---------------------------------------------------------------------------
create or replace function public.create_public_appointment(
  p_studio_id               uuid,
  p_client_id               uuid,
  p_service_id              uuid,
  p_starts_at               timestamptz,
  p_cancellation_token_hash text,
  p_notes                   text default null,
  p_referral_source         text default null
)
returns table (
  result           text,
  appointment_id   uuid,
  starts_at        timestamptz,
  ends_at          timestamptz,
  duration_minutes integer,
  practitioner_id  uuid,
  created_at       timestamptz
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_tz          text;
  v_horizon     integer;
  v_now         timestamptz := now();
  v_service_dur integer;
  v_starts_at   timestamptz;
  v_ends_at     timestamptz;
  v_owner_id    uuid;
  v_avail       text;
  v_appt_id     uuid;
  v_email       text;
  v_local_date  date;
  v_today       date;
  v_created_at  timestamptz;
  v_win_start   timestamptz;
  v_win_end     timestamptz;
  v_capacity    boolean; -- 0566
begin
  -- Lock order matches create_internal_appointment_v2 (0152:13-23): the studio
  -- row first, then the studio capacity advisory lock, then the service row.
  select s.timezone, coalesce(s.public_booking_horizon_months, 3),
         coalesce(s.practitioner_capacity_enabled, false) -- 0566
    into v_tz, v_horizon, v_capacity                      -- 0566
    from public.studios s
   where s.id = p_studio_id
   for update;
  if not found then
    return query select 'studio_not_found'::text, null::uuid, null::timestamptz,
                        null::timestamptz, null::integer, null::uuid, null::timestamptz;
    return;
  end if;
  perform public.acquire_studio_capacity_lock(p_studio_id);

  -- Public-booking readiness: at least one active service AND at least one open
  -- studio-wide weekly day. This mirrors isPubliclyBookable (lib/booking/
  -- readiness.ts:145-150) and adopts the STRICTER `practitioner_id is null`
  -- form the slot loader uses, so the gate cannot pass on a day the loader
  -- would refuse to build slots for.
  if not exists (
        select 1 from public.services sv
         where sv.studio_id = p_studio_id and sv.active = true
      )
     or not exists (
        select 1 from public.studio_availability_default d
         where d.studio_id = p_studio_id
           and d.practitioner_id is null
           and d.is_open = true
           and d.open_time is not null
           and d.close_time is not null
      )
  then
    return query select 'public_booking_unavailable'::text, null::uuid, null::timestamptz,
                        null::timestamptz, null::integer, null::uuid, null::timestamptz;
    return;
  end if;

  -- ONE AUTHORITATIVE START VALUE, ESTABLISHED HERE AND USED END TO END.
  --
  -- Public booking accepts ONLY JavaScript-millisecond timestamps. A browser ISO
  -- string is always millisecond-precise, so a sub-millisecond remainder can
  -- only come from a direct service-role caller — and it is REJECTED, never
  -- silently truncated.
  --
  -- An earlier revision truncated inside the membership comparison but then
  -- derived, persisted and returned the RAW p_starts_at. That split validation
  -- and persistence into two precision domains: `...123999Z` matched the
  -- legitimate `...123000Z` candidate and was then stored as `...123999Z` — an
  -- instant the browser never offered. Rejecting up front makes the value that
  -- passed membership the exact value that is derived from, persisted and
  -- returned.
  if p_starts_at is null
     or p_starts_at is distinct from date_trunc('milliseconds', p_starts_at)
  then
    return query select 'invalid_time'::text, null::uuid, null::timestamptz,
                        null::timestamptz, null::integer, null::uuid, null::timestamptz;
    return;
  end if;
  v_starts_at := p_starts_at;

  -- Future instant. The loader's past-time filter lives in its CALLERS
  -- (lib/booking/slots.ts:34-53), so the command carries its own.
  if v_starts_at <= v_now then
    return query select 'invalid_time'::text, null::uuid, null::timestamptz,
                        null::timestamptz, null::integer, null::uuid, null::timestamptz;
    return;
  end if;

  -- Booking horizon, in the studio's local calendar. DAYS_PER_HORIZON_MONTH is
  -- 31 in lib/booking/horizon.ts:28; both bounds are inclusive there.
  v_today      := (v_now at time zone v_tz)::date;
  v_local_date := (v_starts_at at time zone v_tz)::date;
  if v_local_date < v_today or v_local_date > (v_today + (v_horizon * 31)) then
    return query select 'outside_horizon'::text, null::uuid, null::timestamptz,
                        null::timestamptz, null::integer, null::uuid, null::timestamptz;
    return;
  end if;

  -- Client must belong to this studio and must not be archived. A cross-studio
  -- id returns the SAME code as a missing one — no enumeration.
  select c.email into v_email
    from public.clients c
   where c.id = p_client_id
     and c.studio_id = p_studio_id
     and c.archived_at is null;
  if not found then
    return query select 'invalid_client'::text, null::uuid, null::timestamptz,
                        null::timestamptz, null::integer, null::uuid, null::timestamptz;
    return;
  end if;

  -- Duration is derived from the LOCKED service row. The caller cannot supply
  -- it, and cannot supply an end time.
  select sv.default_duration_minutes into v_service_dur
    from public.services sv
   where sv.id = p_service_id
     and sv.studio_id = p_studio_id
     and sv.active = true
   for update;
  if not found then
    return query select 'invalid_service'::text, null::uuid, null::timestamptz,
                        null::timestamptz, null::integer, null::uuid, null::timestamptz;
    return;
  end if;
  if v_service_dur is null or v_service_dur <= 0 then
    return query select 'invalid_service'::text, null::uuid, null::timestamptz,
                        null::timestamptz, null::integer, null::uuid, null::timestamptz;
    return;
  end if;

  -- Derived from the AUTHORITATIVE start, so the end inherits its exact
  -- millisecond precision.
  v_ends_at := v_starts_at + make_interval(mins => v_service_dur);

  -- Practitioner assignment is SERVER-DERIVED. The public surface offers no
  -- practitioner selection and this command takes no practitioner parameter, so
  -- it cannot be asked to assign one.
  --
  -- EXACTLY ONE ACTIVE OWNER, OR NULL. The schema does not guarantee a single
  -- active owner per studio. An earlier revision used
  -- `order by created_at asc limit 1`, which silently invented a product rule
  -- ("the oldest active owner receives all public bookings") that nothing else
  -- in the system declares, and which would decide appointment attribution, the
  -- notification recipient and the client-facing practitioner name by row
  -- creation order.
  --
  -- The pre-0170 route used `.maybeSingle()`, which ERRORS on multiple rows and
  -- left `owner` null — i.e. it already treated ambiguity as "no practitioner".
  -- This reproduces that outcome deterministically without failing the booking:
  --   0 active owners -> NULL   (unchanged; a studio with no owner still books)
  --   1 active owner  -> that owner
  --   2+ active owners -> NULL  (ambiguous; no arbitrary winner is invented)
  --
  -- ONE STATEMENT, ONE SNAPSHOT. A previous revision counted the active owners
  -- and then re-selected the id in a SECOND statement. Under READ COMMITTED each
  -- statement takes a fresh snapshot, so a concurrent activation/insert/promotion
  -- committing between them could leave the count seeing 1 while the lookup saw
  -- 2 — and a non-STRICT `select ... into` then assigns one unspecified row,
  -- recreating exactly the arbitrary assignment this rule exists to prevent.
  --
  -- `limit 2` is sufficient: the decision only distinguishes zero, one and
  -- more-than-one. The `order by pr.id` is for deterministic materialisation
  -- ONLY — it never picks a winner, because two rows always resolve to NULL.
  with active_owners as materialized (
    select pr.id
      from public.practitioners pr
     where pr.studio_id = p_studio_id
       and pr.active = true
       and pr.role = 'owner'
     order by pr.id
     limit 2
  )
  -- `(array_agg(id))[1]` rather than `min(id)`: uuid has no min/max aggregate in
  -- Postgres. It is only ever read when count(*) = 1, so the array holds exactly
  -- one element and no ordering decides anything.
  select case when count(*) = 1 then (array_agg(id))[1] else null end
    into v_owner_id
    from active_owners;

  -- SERIALIZE AGAINST APPOINTMENT-SOURCE MUTATION (the candidate-set race).
  --
  -- Structural calendar writers (timed blocks, breaks, blockouts, availability)
  -- all take the studio capacity advisory lock this command already holds. The
  -- appointment LIFECYCLE writers do not: public_cancel_appointment_with_token,
  -- practitioner_cancel_appointment, mark_appointment_complete,
  -- mark_appointment_no_show and reschedule_appointment each lock only their own
  -- appointment row and never acquire the advisory lock at all.
  --
  -- That left a real race. A conflict-derived candidate exists only BECAUSE some
  -- appointment generates it: an appointment ending 14:00 with a 30-minute
  -- buffer is what makes 14:30 an offered start. If that appointment is
  -- cancelled after this command validated membership but before it inserted,
  -- 14:30 stops being a public candidate — and nothing else rejects it, because
  -- with the conflict gone there is no overlap for the GiST exclusion and no gap
  -- for HB001. The command would commit an appointment at a time the final
  -- candidate set does not offer.
  --
  -- So the appointment rows that can affect this candidate window are locked
  -- FOR UPDATE, in deterministic id order, BEFORE the candidate set is derived.
  -- A concurrent cancellation of one of them now blocks until this transaction
  -- commits; a cancellation that gets there first makes the candidate vanish and
  -- membership correctly refuses.
  --
  -- LOCK ORDER — studios -> advisory -> services -> appointments. This is the
  -- same order move_or_reassign_appointment uses (studios -> advisory -> appts),
  -- and NO path in the tree acquires the advisory lock AFTER an appointment row
  -- lock, so this introduces no cycle. Only the window's own sources are locked,
  -- never the whole table.
  v_win_start := public.public_booking_local_to_utc(v_local_date, '00:00'::time, v_tz);
  v_win_end   := v_win_start + interval '36 hours';
  perform 1
     from public.appointments a
    where a.studio_id = p_studio_id
      and a.status in ('confirmed', 'completed')
      and a.starts_at < v_win_end
      and a.ends_at   > v_win_start - make_interval(mins => 24 * 60)
    order by a.id
      for update;

  -- 0566 (HON-146): on a capacity-off studio the practitioner is assigned after
  -- the availability check below (which then checks the studio's rules and that
  -- someone eligible can take the whole service), never the owner by default.
  if not v_capacity then
    v_owner_id := null;
  end if;

  v_avail := public.validate_public_booking_slot(
    p_studio_id, v_owner_id, p_service_id, v_starts_at, v_ends_at
  );
  if v_avail <> 'ok' then
    return query select v_avail, null::uuid, null::timestamptz,
                        null::timestamptz, null::integer, null::uuid, null::timestamptz;
    return;
  end if;

  -- 0566 (HON-146, Sam 5 Dec): ASSIGNMENT ON A CAPACITY-OFF STUDIO. An eligible
  -- practitioner who can take the whole service: the any-available resolver's
  -- pick (0222: 7-day load, then the oldest last public assignment), under the
  -- studio lock and the appointment rows locked above, in this transaction.
  -- Nobody: refused. Capacity-on studios keep the sole-active-owner rule above.
  if not v_capacity then
    v_owner_id := public.resolve_public_any_available_practitioner(
      p_studio_id, p_service_id, v_starts_at, v_ends_at
    );
    if v_owner_id is null then
      return query select 'time_unavailable'::text, null::uuid, null::timestamptz,
                          null::timestamptz, null::integer, null::uuid, null::timestamptz;
      return;
    end if;
  end if;

  -- The appointment. Status is a literal; capacity_enabled, buffer_minutes_
  -- snapshot, blocked_ends_at and sync_version are all trigger-derived, and
  -- booked_outside_availability is left at its FALSE default so the soft-buffer
  -- trigger (HB001) always arms. A 23P01 exclusion violation is deliberately not
  -- caught: it must roll the whole transaction back.
  -- Aliased as `a` because this function's RETURNS TABLE puts `created_at` (and
  -- the other output column names) in scope as PL/pgSQL variables; an unqualified
  -- RETURNING would be ambiguous.
  insert into public.appointments as a
    (studio_id, practitioner_id, client_id, service_id,
     starts_at, ends_at, duration_minutes, status,
     notes, cancellation_token_hash, referral_source)
  values
    (p_studio_id, v_owner_id, p_client_id, p_service_id,
     v_starts_at, v_ends_at, v_service_dur, 'confirmed',
     p_notes, p_cancellation_token_hash, p_referral_source)
  returning a.id, a.created_at into v_appt_id, v_created_at;

  -- 0566: the resolver's rotation sees this assignment (as 0416 does for v2).
  if not v_capacity then
    update public.practitioners
       set last_public_assignment_at = v_created_at
     where id = v_owner_id
       and studio_id = p_studio_id;
  end if;

  -- The mandatory audit row, same transaction. Shape is byte-for-byte the one
  -- the route writes today (app/book/[slug]/actions.ts:875-881); the email is
  -- READ FROM the client row rather than accepted from the caller, so no PII
  -- crosses the command boundary and no arbitrary audit JSON can be injected.
  insert into public.appointment_audit
    (appointment_id, actor_type, actor_id, action, details)
  values
    (v_appt_id, 'client', null, 'created',
     jsonb_build_object(
       'source', 'public_booking',
       'email',  v_email,
       'notes',  p_notes
     ));

  return query select 'created'::text, v_appt_id, v_starts_at, v_ends_at,
                      v_service_dur, v_owner_id, v_created_at;
  return;
end;
$$;

create or replace function public.create_public_appointment_v2(
  p_studio_id               uuid,
  p_client_id               uuid,
  p_service_id              uuid,
  p_starts_at               timestamptz,
  p_cancellation_token_hash text,
  p_notes                   text default null,
  p_referral_source         text default null,
  -- G1. NULL preserves the pre-0222 behaviour EXACTLY: assignment is derived
  -- from the active-owner count. Non-NULL is a client's chosen practitioner,
  -- validated below before it is trusted.
  p_practitioner_id         uuid default null
)
returns table (
  result           text,
  appointment_id   uuid,
  starts_at        timestamptz,
  ends_at          timestamptz,
  duration_minutes integer,
  practitioner_id  uuid,
  created_at       timestamptz
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_tz          text;
  v_horizon     integer;
  v_now         timestamptz := now();
  v_service_dur integer;
  v_starts_at   timestamptz;
  v_ends_at     timestamptz;
  v_owner_id    uuid;
  v_avail       text;
  v_appt_id     uuid;
  v_email       text;
  v_local_date  date;
  v_today       date;
  v_created_at  timestamptz;
  v_booking_on  boolean;
  v_capacity    boolean;               -- 0566
  v_assign_late boolean := false;      -- 0566
  v_choice_on   boolean;
  v_win_start   timestamptz;
  v_win_end     timestamptz;
begin
  -- Lock order matches create_internal_appointment_v2 (0152:13-23): the studio
  -- row first, then the studio capacity advisory lock, then the service row.
  -- G1 / CODEX P1 — THE KILL SWITCH IS READ IN THE LOCKING SELECT ITSELF.
  --
  -- `practitioner_capacity_booking_enabled` (0136) is the operator's control
  -- over whether the PUBLIC path may assign a practitioner. The application
  -- also checks it, and an application check CANNOT close this race: an
  -- operator disabling the switch after the TypeScript read but before this
  -- RPC wins the row lock would leave the booking accepted. Reading it HERE,
  -- in the same `for update` that takes the studio row lock, means the value
  -- used is the one committed as of this transaction's lock acquisition and it
  -- cannot change while the transaction lives.
  select s.timezone, coalesce(s.public_booking_horizon_months, 3),
         coalesce(s.practitioner_capacity_booking_enabled, false),
         -- 0416: the named-practitioner gate. Owner switch AND (capacity off OR booking on).
         coalesce(s.public_practitioner_choice_enabled, false)
           and (not s.practitioner_capacity_enabled
                or coalesce(s.practitioner_capacity_booking_enabled, false)),
         coalesce(s.practitioner_capacity_enabled, false) -- 0566
    into v_tz, v_horizon, v_booking_on, v_choice_on, v_capacity -- 0566
    from public.studios s
   where s.id = p_studio_id
   for update;
  if not found then
    return query select 'studio_not_found'::text, null::uuid, null::timestamptz,
                        null::timestamptz, null::integer, null::uuid, null::timestamptz;
    return;
  end if;
  perform public.acquire_studio_capacity_lock(p_studio_id);

  -- Public-booking readiness: at least one active service AND at least one open
  -- studio-wide weekly day. This mirrors isPubliclyBookable (lib/booking/
  -- readiness.ts:145-150) and adopts the STRICTER `practitioner_id is null`
  -- form the slot loader uses, so the gate cannot pass on a day the loader
  -- would refuse to build slots for.
  if not exists (
        select 1 from public.services sv
         where sv.studio_id = p_studio_id and sv.active = true
      )
     or not exists (
        select 1 from public.studio_availability_default d
         where d.studio_id = p_studio_id
           and d.practitioner_id is null
           and d.is_open = true
           and d.open_time is not null
           and d.close_time is not null
      )
  then
    return query select 'public_booking_unavailable'::text, null::uuid, null::timestamptz,
                        null::timestamptz, null::integer, null::uuid, null::timestamptz;
    return;
  end if;

  -- ONE AUTHORITATIVE START VALUE, ESTABLISHED HERE AND USED END TO END.
  --
  -- Public booking accepts ONLY JavaScript-millisecond timestamps. A browser ISO
  -- string is always millisecond-precise, so a sub-millisecond remainder can
  -- only come from a direct service-role caller — and it is REJECTED, never
  -- silently truncated.
  --
  -- An earlier revision truncated inside the membership comparison but then
  -- derived, persisted and returned the RAW p_starts_at. That split validation
  -- and persistence into two precision domains: `...123999Z` matched the
  -- legitimate `...123000Z` candidate and was then stored as `...123999Z` — an
  -- instant the browser never offered. Rejecting up front makes the value that
  -- passed membership the exact value that is derived from, persisted and
  -- returned.
  if p_starts_at is null
     or p_starts_at is distinct from date_trunc('milliseconds', p_starts_at)
  then
    return query select 'invalid_time'::text, null::uuid, null::timestamptz,
                        null::timestamptz, null::integer, null::uuid, null::timestamptz;
    return;
  end if;
  v_starts_at := p_starts_at;

  -- Future instant. The loader's past-time filter lives in its CALLERS
  -- (lib/booking/slots.ts:34-53), so the command carries its own.
  if v_starts_at <= v_now then
    return query select 'invalid_time'::text, null::uuid, null::timestamptz,
                        null::timestamptz, null::integer, null::uuid, null::timestamptz;
    return;
  end if;

  -- Booking horizon, in the studio's local calendar. DAYS_PER_HORIZON_MONTH is
  -- 31 in lib/booking/horizon.ts:28; both bounds are inclusive there.
  v_today      := (v_now at time zone v_tz)::date;
  v_local_date := (v_starts_at at time zone v_tz)::date;
  if v_local_date < v_today or v_local_date > (v_today + (v_horizon * 31)) then
    return query select 'outside_horizon'::text, null::uuid, null::timestamptz,
                        null::timestamptz, null::integer, null::uuid, null::timestamptz;
    return;
  end if;

  -- Client must belong to this studio and must not be archived. A cross-studio
  -- id returns the SAME code as a missing one — no enumeration.
  select c.email into v_email
    from public.clients c
   where c.id = p_client_id
     and c.studio_id = p_studio_id
     and c.archived_at is null;
  if not found then
    return query select 'invalid_client'::text, null::uuid, null::timestamptz,
                        null::timestamptz, null::integer, null::uuid, null::timestamptz;
    return;
  end if;

  -- Duration is derived from the LOCKED service row. The caller cannot supply
  -- it, and cannot supply an end time.
  select sv.default_duration_minutes into v_service_dur
    from public.services sv
   where sv.id = p_service_id
     and sv.studio_id = p_studio_id
     and sv.active = true
   for update;
  if not found then
    return query select 'invalid_service'::text, null::uuid, null::timestamptz,
                        null::timestamptz, null::integer, null::uuid, null::timestamptz;
    return;
  end if;
  if v_service_dur is null or v_service_dur <= 0 then
    return query select 'invalid_service'::text, null::uuid, null::timestamptz,
                        null::timestamptz, null::integer, null::uuid, null::timestamptz;
    return;
  end if;

  -- Derived from the AUTHORITATIVE start, so the end inherits its exact
  -- millisecond precision.
  v_ends_at := v_starts_at + make_interval(mins => v_service_dur);

  -- =====================================================================
  -- PRACTITIONER ASSIGNMENT — two paths. The legacy one is preserved VERBATIM.
  -- =====================================================================
  if p_practitioner_id is not null then
    -- THE SWITCH, FIRST, AND UNDER THE LOCK TAKEN AT THE TOP. A disabled
    -- studio may not receive a practitioner-scoped booking at all, so this
    -- precedes every other practitioner check: there is nothing to validate
    -- about an assignment that is not permitted. Refusing rather than silently
    -- dropping to "any available" is deliberate -- a caller that named a
    -- practitioner must not be told the booking succeeded as something else.
    if not v_choice_on then
      return query select 'practitioner_assignment_disabled'::text,
                          null::uuid, null::timestamptz,
                          null::timestamptz, null::integer, null::uuid, null::timestamptz;
      return;
    end if;

    -- CHOSEN BY THE CLIENT. Validated before it is trusted: it must be THIS
    -- studio's, active, and a treating role. A receptionist cannot reach here
    -- twice over — the role filter excludes it, and a receptionist is not a
    -- `practitioners` row at all (`studio_receptionists`, 0216:47).
    --
    -- Read inside this transaction, which already holds the studio row lock
    -- taken at the top, so a concurrent deactivation cannot slip between this
    -- check and the insert.
    if not exists (
      select 1
        from public.practitioners pr
       where pr.id = p_practitioner_id
         and pr.studio_id = p_studio_id
         and pr.active
         and pr.role in ('owner', 'practitioner')
         -- 0416: a practitioner whose name is an email address cannot be chosen.
         and coalesce(pr.display_name, '') !~ '[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+'
    ) then
      return query select 'invalid_practitioner'::text, null::uuid, null::timestamptz,
                          null::timestamptz, null::integer, null::uuid, null::timestamptz;
      return;
    end if;
    v_owner_id := p_practitioner_id;
  elsif v_booking_on then
    -- =================================================================
    -- G1 / CODEX P2 — "ANY AVAILABLE" MUST RESOLVE TO SOMEONE ELIGIBLE.
    -- =================================================================
    --
    -- THE DEFECT THIS REPLACES. With booking enabled, "Any available" (the
    -- DEFAULT choice) submitted no practitioner and fell through to the legacy
    -- owner path below. On a studio whose sole active owner is NOT pinned to
    -- the service while other practitioners are, that picked the owner and the
    -- validator then returned `not_eligible` -- so the page advertised eligible
    -- practitioners, showed a grid, and its DEFAULT booking path failed every
    -- time until the visitor explicitly chose a name.
    --
    -- Resolved against the AUTHORITATIVE RULE rather than a reimplementation of
    -- it: each candidate is offered to `validate_public_booking_slot_v2`, the
    -- same function that will re-validate the winner below, so "available"
    -- cannot mean one thing here and another there. That function is `stable`
    -- and the loop is bounded by the studio's eligible practitioners.
    --
    -- ELIGIBILITY IS THE SAME TWO-PART RULE used by the validator and by 0170:
    -- active, treating role, and -- only when the service HAS an eligibility
    -- list -- on that list. A studio that never configured
    -- `service_practitioners` keeps working.
    --
    -- THE ORDER IS `pr.id` AND THAT IS NOT A PRODUCT CLAIM. Something must be
    -- deterministic or two identical requests could resolve differently, but
    -- this is a stable arbitrary tiebreak among equals, NOT a statement that
    -- lower ids have priority. The same file already refuses to invent
    -- "the oldest active owner receives all public bookings"; this comment
    -- exists so the next reader does not mistake determinism for policy.
    -- NO OWNER PRIVILEGE HERE. The fair rule decides, and the owner competes in
    -- it on the same terms as everyone else.
    --
    -- An earlier revision computed the legacy exactly-one-active-owner answer
    -- first and kept it whenever the validator still accepted it, so the owner
    -- was only ever passed over when they were ineligible or busy. That is
    -- precisely what `PRACTITIONER_CAPACITY_ARCHITECTURE.md:293-297` forbids --
    -- "never silently assigns the owner" -- and with it in place repeated
    -- default bookings concentrated on the owner regardless of workload, which
    -- is the behaviour the fair rule exists to remove.
    --
    -- IT WAS KEPT BECAUSE OF A TEST, AND THE TEST IS THE THING THAT IS WRONG.
    -- 0222's "NULL reproduces 0170 exactly" control asserts owner assignment
    -- under capacity LIVE, because `seedFettStudio` defaults to
    -- `capacity: "live"` -- a fixture default, not a product decision. The
    -- equivalence that control legitimately protects is the CAPACITY-OFF path,
    -- which the `else` branch below leaves byte-for-byte unchanged. That
    -- control is narrowed to its real subject in the same change; it is not
    -- weakened, and the capacity-ON contract is not bent to fit it.
    v_owner_id := public.resolve_public_any_available_practitioner(
      p_studio_id, p_service_id, v_starts_at, v_ends_at
    );

    -- NOBODY ELIGIBLE IS FREE AT THIS INSTANT. Refused, and deliberately NOT
    -- degraded to the owner: attributing the booking to someone the service
    -- does not permit is the silent misattribution this whole change exists to
    -- stop. The page offered this time, so a refusal here means the page and
    -- the chain disagreed -- which the caller logs rather than hides.
    if v_owner_id is null then
      return query select 'no_practitioner_available'::text, null::uuid,
                          null::timestamptz, null::timestamptz, null::integer,
                          null::uuid, null::timestamptz;
      return;
    end if;
  elsif not v_capacity then
    -- 0566 (HON-146): No preference on a capacity-off studio is assigned after
    -- the availability check, as in create_public_appointment.
    v_assign_late := true;
  else
    -- Practitioner assignment is SERVER-DERIVED. The public surface offers no
    -- practitioner selection and this command takes no practitioner parameter, so
    -- it cannot be asked to assign one.
    --
    -- EXACTLY ONE ACTIVE OWNER, OR NULL. The schema does not guarantee a single
    -- active owner per studio. An earlier revision used
    -- `order by created_at asc limit 1`, which silently invented a product rule
    -- ("the oldest active owner receives all public bookings") that nothing else
    -- in the system declares, and which would decide appointment attribution, the
    -- notification recipient and the client-facing practitioner name by row
    -- creation order.
    --
    -- The pre-0170 route used `.maybeSingle()`, which ERRORS on multiple rows and
    -- left `owner` null — i.e. it already treated ambiguity as "no practitioner".
    -- This reproduces that outcome deterministically without failing the booking:
    --   0 active owners -> NULL   (unchanged; a studio with no owner still books)
    --   1 active owner  -> that owner
    --   2+ active owners -> NULL  (ambiguous; no arbitrary winner is invented)
    --
    -- ONE STATEMENT, ONE SNAPSHOT. A previous revision counted the active owners
    -- and then re-selected the id in a SECOND statement. Under READ COMMITTED each
    -- statement takes a fresh snapshot, so a concurrent activation/insert/promotion
    -- committing between them could leave the count seeing 1 while the lookup saw
    -- 2 — and a non-STRICT `select ... into` then assigns one unspecified row,
    -- recreating exactly the arbitrary assignment this rule exists to prevent.
    --
    -- `limit 2` is sufficient: the decision only distinguishes zero, one and
    -- more-than-one. The `order by pr.id` is for deterministic materialisation
    -- ONLY — it never picks a winner, because two rows always resolve to NULL.
    with active_owners as materialized (
      select pr.id
        from public.practitioners pr
       where pr.studio_id = p_studio_id
         and pr.active = true
         and pr.role = 'owner'
       order by pr.id
       limit 2
    )
    -- `(array_agg(id))[1]` rather than `min(id)`: uuid has no min/max aggregate in
    -- Postgres. It is only ever read when count(*) = 1, so the array holds exactly
    -- one element and no ordering decides anything.
    select case when count(*) = 1 then (array_agg(id))[1] else null end
      into v_owner_id
      from active_owners;
  end if;

  -- SERIALIZE AGAINST APPOINTMENT-SOURCE MUTATION (the candidate-set race).
  --
  -- Structural calendar writers (timed blocks, breaks, blockouts, availability)
  -- all take the studio capacity advisory lock this command already holds. The
  -- appointment LIFECYCLE writers do not: public_cancel_appointment_with_token,
  -- practitioner_cancel_appointment, mark_appointment_complete,
  -- mark_appointment_no_show and reschedule_appointment each lock only their own
  -- appointment row and never acquire the advisory lock at all.
  --
  -- That left a real race. A conflict-derived candidate exists only BECAUSE some
  -- appointment generates it: an appointment ending 14:00 with a 30-minute
  -- buffer is what makes 14:30 an offered start. If that appointment is
  -- cancelled after this command validated membership but before it inserted,
  -- 14:30 stops being a public candidate — and nothing else rejects it, because
  -- with the conflict gone there is no overlap for the GiST exclusion and no gap
  -- for HB001. The command would commit an appointment at a time the final
  -- candidate set does not offer.
  --
  -- So the appointment rows that can affect this candidate window are locked
  -- FOR UPDATE, in deterministic id order, BEFORE the candidate set is derived.
  -- A concurrent cancellation of one of them now blocks until this transaction
  -- commits; a cancellation that gets there first makes the candidate vanish and
  -- membership correctly refuses.
  --
  -- LOCK ORDER — studios -> advisory -> services -> appointments. This is the
  -- same order move_or_reassign_appointment uses (studios -> advisory -> appts),
  -- and NO path in the tree acquires the advisory lock AFTER an appointment row
  -- lock, so this introduces no cycle. Only the window's own sources are locked,
  -- never the whole table.
  v_win_start := public.public_booking_local_to_utc(v_local_date, '00:00'::time, v_tz);
  v_win_end   := v_win_start + interval '36 hours';
  perform 1
     from public.appointments a
    where a.studio_id = p_studio_id
      and a.status in ('confirmed', 'completed')
      and a.starts_at < v_win_end
      and a.ends_at   > v_win_start - make_interval(mins => 24 * 60)
    order by a.id
      for update;

  -- ROUTE THE AVAILABILITY AUTHORITY BY WHETHER A PRACTITIONER WAS CHOSEN.
  --
  -- This is the difference between a practitioner parameter and practitioner
  -- SELECTION. An earlier revision of this command passed the practitioner and
  -- still called the legacy validator; because that validator is studio-wide by
  -- construction, two clients choosing two different practitioners for the same
  -- instant got 'time_unavailable' — precisely the five-practitioner case the
  -- feature exists for. A parameter alone is not selection.
  --
  -- NULL keeps the LEGACY validator, verbatim, so an existing public booking is
  -- validated by exactly the authority it is validated by today.
  --
  -- THE BRANCH FOLLOWS THE RESOLVED ASSIGNMENT, NOT THE PARAMETER. It used to
  -- read `p_practitioner_id is not null`, which was right while NULL always
  -- meant the legacy owner path. Now that "Any available" resolves to a
  -- practitioner under the branch above, keying on the parameter would hand a
  -- practitioner-SCOPED assignment to the STUDIO-WIDE validator -- the two
  -- engines disagreeing again, one layer down.
  --
  -- Legacy is untouched: with booking off, `v_booking_on` is false and the
  -- legacy validator still receives whatever the owner path produced, verbatim.
  -- This is also the authoritative revalidation of a choice the browser or the
  -- action may have resolved against stale state.
  if p_practitioner_id is not null or (v_booking_on and v_owner_id is not null) then
    v_avail := public.validate_public_booking_slot_v2(
      p_studio_id, v_owner_id, p_service_id, v_starts_at, v_ends_at
    );
  else
    v_avail := public.validate_public_booking_slot(
      p_studio_id, v_owner_id, p_service_id, v_starts_at, v_ends_at
    );
  end if;
  if v_avail <> 'ok' then
    return query select v_avail, null::uuid, null::timestamptz,
                        null::timestamptz, null::integer, null::uuid, null::timestamptz;
    return;
  end if;

  -- 0566 (HON-146): the resolver's pick among eligible practitioners who can
  -- take the whole service, in this transaction under the studio lock; nobody:
  -- refused, never the owner by default.
  if v_assign_late then
    v_owner_id := public.resolve_public_any_available_practitioner(
      p_studio_id, p_service_id, v_starts_at, v_ends_at
    );
    if v_owner_id is null then
      return query select 'time_unavailable'::text, null::uuid, null::timestamptz,
                          null::timestamptz, null::integer, null::uuid, null::timestamptz;
      return;
    end if;
  end if;

  -- The appointment. Status is a literal; capacity_enabled, buffer_minutes_
  -- snapshot, blocked_ends_at and sync_version are all trigger-derived, and
  -- booked_outside_availability is left at its FALSE default so the soft-buffer
  -- trigger (HB001) always arms. A 23P01 exclusion violation is deliberately not
  -- caught: it must roll the whole transaction back.
  -- Aliased as `a` because this function's RETURNS TABLE puts `created_at` (and
  -- the other output column names) in scope as PL/pgSQL variables; an unqualified
  -- RETURNING would be ambiguous.
  insert into public.appointments as a
    (studio_id, practitioner_id, client_id, service_id,
     starts_at, ends_at, duration_minutes, status,
     notes, cancellation_token_hash, referral_source)
  values
    (p_studio_id, v_owner_id, p_client_id, p_service_id,
     v_starts_at, v_ends_at, v_service_dur, 'confirmed',
     p_notes, p_cancellation_token_hash, p_referral_source)
  returning a.id, a.created_at into v_appt_id, v_created_at;

  -- RECORD THE ASSIGNMENT FACT — only here, only now.
  --
  -- This is the second key of the fair ordering (see the resolver's header), and
  -- where it is written is the whole of its correctness:
  --
  --   * AFTER the insert succeeded, so only a CREATED assignment advances it. A
  --     refusal returns earlier and leaves the fact untouched -- which matters
  --     because every refusal path in this command RETURNS a row rather than
  --     raising, so anything written before them would commit.
  --   * INSIDE this command's transaction, holding the studios row lock and the
  --     studio capacity advisory lock, so two concurrent assignments cannot
  --     interleave a read of this column with the other's write and both pick
  --     the same practitioner as "oldest".
  --   * ONLY when capacity assignment is ON (`v_booking_on`). With the switch
  --     off the legacy branch assigns the single active owner and no fair rule
  --     runs, so recording a history the ordering never consults would be noise
  --     that silently re-ranks the studio the day the switch is turned on.
  --   * FOR EXPLICIT SELECTIONS TOO, not just resolver-chosen ones. A visitor
  --     naming a practitioner is still a successful public assignment of that
  --     practitioner, and omitting it would make heavily hand-picked
  --     practitioners read as "never assigned" and therefore sort FIRST --
  --     inverting the rule exactly where it matters most.
  --
  -- `v_owner_id` is the assigned practitioner on both paths by this point.
  if (v_booking_on or v_assign_late) and v_owner_id is not null then -- 0566
    update public.practitioners
       set last_public_assignment_at = v_created_at
     where id = v_owner_id
       and studio_id = p_studio_id;
  end if;

  -- The mandatory audit row, same transaction. Shape is byte-for-byte the one
  -- the route writes today (app/book/[slug]/actions.ts:875-881); the email is
  -- READ FROM the client row rather than accepted from the caller, so no PII
  -- crosses the command boundary and no arbitrary audit JSON can be injected.
  -- AUDIT, through the SHARED HELPER rather than an inlined INSERT.
  --
  -- This is the one place v2 deliberately departs from carrying 0170 verbatim,
  -- and it is a deviation TOWARDS this schema's own convention.
  -- tests/db/appointment-audit-invariant.db.test.ts PINS the exact set of
  -- functions that insert into appointment_audit, and an inlined INSERT here
  -- would make v2 a NINTH writer. That guard exists because appointment_audit
  -- is append-only history: growing the writer census must be a conscious act,
  -- and it caught this.
  --
  -- The repair commands of 0173 already took this route, and that file records
  -- why: "a future audit change has one insertion point to migrate, and this
  -- list stays legible". write_appointment_audit is a pure pass-through insert
  -- of exactly these five columns, so THE ROW IS IDENTICAL — same
  -- appointment_id, actor_type 'client', null actor_id, action 'created' and
  -- the same details object. studio_id is trigger-derived in both shapes.
  perform public.write_appointment_audit(
    v_appt_id,
    'client',
    null,
    'created',
    jsonb_build_object(
      'source', 'public_booking',
      'email',  v_email,
      'notes',  p_notes
    )
  );

  return query select 'created'::text, v_appt_id, v_starts_at, v_ends_at,
                      v_service_dur, v_owner_id, v_created_at;
  return;
end;
$$;

comment on function public.create_public_appointment(uuid, uuid, uuid, timestamptz, text, text, text) is
  'Atomic public booking: creates the appointment AND its mandatory appointment_audit row in one transaction. Derives duration, end time, status, practitioner, capacity and buffer fields from database state; the caller cannot request a custom duration, an outside-hours override, a status, or arbitrary audit details. Practitioner (0566): on a capacity-off studio the any-available resolver''s pick among eligible practitioners who can take the whole service, else refused; with capacity on, the SOLE active owner, otherwise null. Service-role only.';

-- Re-asserted for the redefined commands (unchanged from 0170 and 0416).
revoke execute on function public.create_public_appointment(uuid, uuid, uuid, timestamptz, text, text, text) from public;
revoke execute on function public.create_public_appointment(uuid, uuid, uuid, timestamptz, text, text, text) from anon;
revoke execute on function public.create_public_appointment(uuid, uuid, uuid, timestamptz, text, text, text) from authenticated;
revoke execute on function public.create_public_appointment(uuid, uuid, uuid, timestamptz, text, text, text) from service_role;
grant execute on function public.create_public_appointment(uuid, uuid, uuid, timestamptz, text, text, text) to service_role;
revoke execute on function public.create_public_appointment_v2(uuid, uuid, uuid, timestamptz, text, text, text, uuid) from public;
revoke execute on function public.create_public_appointment_v2(uuid, uuid, uuid, timestamptz, text, text, text, uuid) from anon;
revoke execute on function public.create_public_appointment_v2(uuid, uuid, uuid, timestamptz, text, text, text, uuid) from authenticated;
revoke execute on function public.create_public_appointment_v2(uuid, uuid, uuid, timestamptz, text, text, text, uuid) from service_role;
grant execute on function public.create_public_appointment_v2(uuid, uuid, uuid, timestamptz, text, text, text, uuid) to service_role;

commit;
