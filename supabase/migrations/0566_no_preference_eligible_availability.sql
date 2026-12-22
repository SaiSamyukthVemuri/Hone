-- 0566 -- HON-146: Any available books only an eligible practitioner who can take the
-- whole visit, on studios without capacity mode whose owner switched it on.
-- ORDER: apply this BEFORE the application change ships
--
-- WHY. Without capacity mode, a booking with no named practitioner is given to the
-- sole active owner and checked against the studio's hours alone. That is right while
-- everyone shares those hours. Once the owner lets clients choose a practitioner (0416)
-- or turns individual hours on (0565), the owner may be off, or not the fair pick, at a
-- time the page offers as Any available.
--
-- WHAT. The capacity-mode rule that already exists, resolve_public_any_available_practitioner
-- (0222: eligible for the service, free for the whole visit, least loaded, then longest
-- since the last public assignment), now also answers for those studios:
--   * create_public_booking_hold (0470) and create_public_appointment_v2 (0416), the hold
--     and the confirm of the booking steps: when EITHER owner switch is on. Confirming
--     asks the resolver again under the studio lock.
--   * create_public_appointment (0170), which the older booking page, the older portal
--     booking and waitlist invitations use. Those never show a choice, so only
--     individual hours change them.
-- The three bodies are their sources verbatim except the lines marked 0566.
--
-- WHAT DOES NOT CHANGE. A studio with both switches off, and every studio in capacity
-- mode, takes the branch it took before. No table, trigger, policy or row changes, no
-- new function, and no second availability rule. While capacity mode is off, bookings
-- stay on the studio's one timeline: two clients never share a time, whoever is assigned.
--
-- LOCKS. Unchanged: studios row, studio capacity lock, service, then appointments.
-- NOT hosted-applied. Needs 0565. Down file:
-- supabase/rollbacks/0566_no_preference_eligible_availability.down.sql

begin;
set local lock_timeout = '5s';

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
  v_own_hours   boolean; -- 0566
begin
  -- Lock order matches create_internal_appointment_v2 (0152:13-23): the studio
  -- row first, then the studio capacity advisory lock, then the service row.
  select s.timezone, coalesce(s.public_booking_horizon_months, 3),
         not s.practitioner_capacity_enabled and s.practitioner_hours_enabled -- 0566
    into v_tz, v_horizon, v_own_hours                                         -- 0566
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

  -- 0566 (HON-146): with individual hours on, the owner may be off when the studio is
  -- open, so the booking goes to an eligible practitioner who can take all of it.
  if v_own_hours then
    v_owner_id := public.resolve_public_any_available_practitioner(
      p_studio_id, p_service_id, v_starts_at, v_ends_at
    );
    v_avail := case when v_owner_id is null then 'time_unavailable' else 'ok' end;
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

  -- 0566: the resolver's rotation sees this assignment, as in v2.
  if v_own_hours then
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
         coalesce(s.practitioner_capacity_booking_enabled, false)
           -- 0566: without capacity mode, either owner switch turns Any available on.
           or (not s.practitioner_capacity_enabled
               and (s.public_practitioner_choice_enabled or s.practitioner_hours_enabled)),
         -- 0416: the named-practitioner gate. Owner switch AND (capacity off OR booking on).
         coalesce(s.public_practitioner_choice_enabled, false)
           and (not s.practitioner_capacity_enabled
                or coalesce(s.practitioner_capacity_booking_enabled, false))
    into v_tz, v_horizon, v_booking_on, v_choice_on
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
  if v_booking_on and v_owner_id is not null then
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

create or replace function public.create_public_booking_hold(
  p_studio_id uuid,
  p_client_id uuid,
  p_service_id uuid,
  p_starts_at timestamptz,
  p_practitioner_id uuid default null
)
returns table (result text, hold_id uuid, starts_at timestamptz, ends_at timestamptz, expires_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare
  v_tz text;
  v_horizon integer;
  v_mode text;
  v_enabled boolean;
  v_capacity boolean;
  v_booking_on boolean;
  v_buffer integer;
  v_archived boolean;
  v_awaiting boolean;
  v_duration integer;
  v_ends timestamptz;
  v_owner uuid;
  v_avail text;
  v_hold uuid;
  v_expires timestamptz;
begin
  select s.timezone, coalesce(s.public_booking_horizon_months, 3), s.new_client_admission_mode,
         s.booking_steps_v6_enabled, s.practitioner_capacity_enabled,
         coalesce(s.practitioner_capacity_booking_enabled, false)
           -- 0566: without capacity mode, either owner switch turns Any available on.
           or (not s.practitioner_capacity_enabled
               and (s.public_practitioner_choice_enabled or s.practitioner_hours_enabled)), greatest(coalesce(s.buffer_minutes, 0), 0)
    into v_tz, v_horizon, v_mode, v_enabled, v_capacity, v_booking_on, v_buffer
    from public.studios s where s.id = p_studio_id
   for update;
  if not found then
    return query select 'studio_not_found'::text, null::uuid, null::timestamptz, null::timestamptz, null::timestamptz; return;
  end if;
  if not v_enabled then
    return query select 'not_enabled'::text, null::uuid, null::timestamptz, null::timestamptz, null::timestamptz; return;
  end if;
  perform public.acquire_studio_capacity_lock(p_studio_id);

  select c.archived_at is not null, c.awaiting_first_booking into v_archived, v_awaiting
    from public.clients c where c.id = p_client_id and c.studio_id = p_studio_id;
  if not found or v_archived then
    return query select 'client_unavailable'::text, null::uuid, null::timestamptz, null::timestamptz, null::timestamptz; return;
  end if;
  if v_awaiting and v_mode is distinct from 'open' then
    return query select 'new_client_admission_refused'::text, null::uuid, null::timestamptz, null::timestamptz, null::timestamptz; return;
  end if;

  select sv.default_duration_minutes into v_duration
    from public.services sv
   where sv.id = p_service_id and sv.studio_id = p_studio_id and sv.active = true
   for update;
  if not found or v_duration is null or v_duration <= 0 then
    return query select 'invalid_service'::text, null::uuid, null::timestamptz, null::timestamptz, null::timestamptz; return;
  end if;

  if p_starts_at is null or p_starts_at <= now() then
    return query select 'invalid_time'::text, null::uuid, null::timestamptz, null::timestamptz, null::timestamptz; return;
  end if;
  if (p_starts_at at time zone v_tz)::date > (now() at time zone v_tz)::date + (v_horizon * 31) then
    return query select 'outside_horizon'::text, null::uuid, null::timestamptz, null::timestamptz, null::timestamptz; return;
  end if;
  v_ends := p_starts_at + make_interval(mins => v_duration);

  if p_practitioner_id is not null then
    v_avail := public.validate_public_booking_slot_v2(p_studio_id, p_practitioner_id, p_service_id, p_starts_at, v_ends);
    v_owner := p_practitioner_id;
  elsif v_booking_on then
    -- "Any available" holds use the same resolver confirmation uses (0416), so an owner
    -- who is not eligible for the service cannot refuse a slot an eligible practitioner can take.
    -- The hold stays unassigned; confirmation resolves the practitioner again under its own lock.
    if public.resolve_public_any_available_practitioner(p_studio_id, p_service_id, p_starts_at, v_ends) is null then
      return query select 'no_practitioner_available'::text, null::uuid, null::timestamptz, null::timestamptz, null::timestamptz; return;
    end if;
    v_avail := 'ok';
    v_owner := null;
  else
    select case when count(*) = 1 then (array_agg(pr.id))[1] else null end into v_owner
      from (select p.id from public.practitioners p
             where p.studio_id = p_studio_id and p.active = true and p.role = 'owner'
             order by p.id limit 2) pr;
    v_avail := public.validate_public_booking_slot(p_studio_id, v_owner, p_service_id, p_starts_at, v_ends);
    v_owner := null;
  end if;
  if v_avail <> 'ok' then
    return query select v_avail, null::uuid, null::timestamptz, null::timestamptz, null::timestamptz; return;
  end if;

  if exists (
    select 1 from public.public_booking_holds h
     where h.studio_id = p_studio_id
       and h.client_id <> p_client_id
       and h.released_at is null and h.consumed_at is null
       and h.expires_at > now()
       and h.starts_at < v_ends + make_interval(mins => v_buffer)
       and h.ends_at + make_interval(mins => v_buffer) > p_starts_at
       and (not v_capacity or h.practitioner_id is null or v_owner is null or h.practitioner_id = v_owner)
  ) then
    return query select 'slot_held'::text, null::uuid, null::timestamptz, null::timestamptz, null::timestamptz; return;
  end if;

  update public.public_booking_holds h
     set released_at = now()
   where h.client_id = p_client_id and h.released_at is null and h.consumed_at is null;

  v_expires := now() + interval '20 minutes';
  insert into public.public_booking_holds
    (studio_id, client_id, service_id, practitioner_id, starts_at, ends_at, expires_at)
  values (p_studio_id, p_client_id, p_service_id, v_owner, p_starts_at, v_ends, v_expires)
  returning id into v_hold;

  return query select 'created'::text, v_hold, p_starts_at, v_ends, v_expires;
end;
$$;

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
revoke execute on function public.create_public_booking_hold(uuid, uuid, uuid, timestamptz, uuid) from public;
revoke execute on function public.create_public_booking_hold(uuid, uuid, uuid, timestamptz, uuid) from anon;
revoke execute on function public.create_public_booking_hold(uuid, uuid, uuid, timestamptz, uuid) from authenticated;
revoke execute on function public.create_public_booking_hold(uuid, uuid, uuid, timestamptz, uuid) from service_role;
grant execute on function public.create_public_booking_hold(uuid, uuid, uuid, timestamptz, uuid) to service_role;

commit;
