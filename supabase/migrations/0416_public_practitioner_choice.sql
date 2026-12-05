-- ===========================================================================
-- 0416 -- HON-48: let a studio's owner offer "choose a practitioner" publicly.
-- ===========================================================================
-- WHY. 0222/0225 refuse every named practitioner unless
-- practitioner_capacity_booking_enabled is on, and CHECK
-- studios_capacity_booking_valid (0136) forbids booking-on while capacity is
-- off. So no capacity-off studio can ever accept a chosen practitioner.
--
-- WHAT.
--   1. studios.public_practitioner_choice_enabled, default false, written by the
--      owner through the existing "studios: owners update" policy.
--   2. The named-practitioner gate in both v2 commands becomes
--        choice_on = switch AND (capacity off OR capacity booking on)
--      the same (not capacity or booking) form the desk uses (0376). The
--      operator's pause still binds while capacity is on.
--   3. public_booking_practitioner_options_for_service: active owner/treating
--      practitioners who are eligible for the service AND have a non-blank
--      display name that is not an email address. No email is returned. Empty
--      while the gate is closed.
--   4. Both commands refuse a named practitioner whose display name is an
--      email address (invalid_practitioner). 0081, 0141 and 0218 seed
--      display_name from the sign-in email when an invite has no name, and no
--      practitioner email may reach a client. The shape is the application's
--      (lib/email/client-facing-practitioner-name.ts, EMAIL_SHAPE):
--        [^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+  (anywhere in the name)
-- Both commands are carried VERBATIM from 0222/0225 except the gate lines
-- marked 0416. v_booking_on is unchanged everywhere else, so capacity-on
-- behaviour and the capacity-off "No preference" legacy path are untouched.
-- Booking is by the engine's own studio-wide rules: a chosen practitioner is
-- attribution, not parallelism, while capacity is off.
-- Inert until the application calls the v2 commands.
-- ===========================================================================
begin;

set local lock_timeout = '5s';

alter table public.studios
  add column if not exists public_practitioner_choice_enabled boolean not null default false;

comment on column public.studios.public_practitioner_choice_enabled is
  'Owner switch (HON-48). Lets public booking offer a practitioner choice. Effective only while (not practitioner_capacity_enabled or practitioner_capacity_booking_enabled).';

create or replace function public.public_booking_practitioner_options_for_service(
  p_studio_id  uuid,
  p_service_id uuid
)
returns table (
  practitioner_id uuid,
  public_name     text
)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select p.id, btrim(p.display_name)
    from public.studios s
    join public.services sv on sv.studio_id = s.id and sv.id = p_service_id and sv.active
    join public.practitioners p on p.studio_id = s.id
   where s.id = p_studio_id
     and coalesce(s.public_practitioner_choice_enabled, false)
     and (not s.practitioner_capacity_enabled
          or coalesce(s.practitioner_capacity_booking_enabled, false))
     and p.active
     and p.role in ('owner', 'practitioner')
     and nullif(btrim(p.display_name), '') is not null
     -- 0416: an email-valued name is never a public name (see header item 4).
     and p.display_name !~ '[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+'
     and (   not exists (select 1 from public.service_practitioners sp where sp.service_id = p_service_id)
          or exists (select 1 from public.service_practitioners sp
                      where sp.service_id = p_service_id and sp.practitioner_id = p.id))
   order by (p.role = 'owner') desc, btrim(p.display_name), p.id;
$$;

revoke execute on function public.public_booking_practitioner_options_for_service(uuid, uuid) from public;
revoke execute on function public.public_booking_practitioner_options_for_service(uuid, uuid) from anon;
revoke execute on function public.public_booking_practitioner_options_for_service(uuid, uuid) from authenticated;
revoke execute on function public.public_booking_practitioner_options_for_service(uuid, uuid) from service_role;
grant execute on function public.public_booking_practitioner_options_for_service(uuid, uuid) to service_role;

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
         coalesce(s.practitioner_capacity_booking_enabled, false),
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

create or replace function public.create_public_appointment_for_new_client_v2(
  p_studio_id               uuid,
  p_client_id               uuid,
  p_client_name             text,
  p_client_email            text,
  p_client_phone            text,
  p_sms_consent_at          timestamptz,
  p_service_id              uuid,
  p_starts_at               timestamptz,
  p_cancellation_token_hash text,
  p_legacy_bridge_waitlist  boolean,
  p_notes                   text default null,
  p_referral_source         text default null,
  -- SERVER-DERIVED, from the locked redemption that just spent the invitation.
  -- NULL is the ordinary path; non-null composes 0195's conversion instead, which
  -- is the same branch the application already made on `redeemedEntryId`.
  p_entry_id                uuid default null,
  -- G1. NULL preserves 0204 EXACTLY: the delegate derives assignment from the
  -- active-owner count. Non-NULL is the client's chosen practitioner, validated
  -- by the delegate rather than here.
  p_practitioner_id         uuid default null
)
returns table (
  result           text,
  appointment_id   uuid,
  starts_at        timestamptz,
  ends_at          timestamptz,
  duration_minutes integer,
  practitioner_id  uuid,
  created_at       timestamptz,
  client_id        uuid,
  -- THE WINNING CLIENT'S OWN CONTACT STATE, not the submission's.
  --
  -- The id alone was not enough. When another writer created the same-studio
  -- email first, this command adopts THAT row - and the caller went on using the
  -- values a visitor had typed, so a post-commit SMS could go to the submitted
  -- phone under submitted consent while the appointment belonged to a client
  -- whose stored phone or consent differed. The authoritative profile is
  -- returned so the caller never has to guess which it is holding.
  client_name            text,
  client_phone           text,
  client_sms_consent_at  timestamptz,
  client_sms_opted_out_at timestamptz
)
language plpgsql
volatile
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  -- The OPERATION, not just the mode: an invitation may admit under `waitlist`,
  -- an ordinary booking may not, and neither may under `closed` or `unknown`.
  v_gate      text := public.assert_new_client_admission(
    p_studio_id,
    case when p_entry_id is null then 'book' else 'invited_book' end,
    p_legacy_bridge_waitlist
  );
  v_client_id     uuid := p_client_id;
  v_archived      boolean;
  v_name          text;
  v_phone         text;
  v_consent_at    timestamptz;
  v_opted_out_at  timestamptz;
  -- Did THIS transaction insert the client row? Only then is there anything of
  -- ours to undo when the delegate refuses.
  v_created_client boolean := false;
  -- The delegate's verdict, CAPTURED rather than streamed. `return query
  -- select … from <delegate>()` sends the refusal straight to the caller and
  -- leaves nothing to inspect, which is why the leak was invisible from here.
  v_result        text;
  v_appt_id       uuid;
  v_starts        timestamptz;
  v_ends          timestamptz;
  v_dur           integer;
  -- PRE-INSERT availability check only. Deliberately NOT v_starts/v_ends/v_dur:
  -- those three are the DELEGATE'S OUTPUT, written by the `into` clauses below,
  -- and must not hold a value before it runs.
  v_pre_dur       integer;
  v_pre_ends      timestamptz;
  v_pre_avail     text;
  v_pract         uuid;
  v_appt_created  timestamptz;
begin
  if v_gate <> 'ok' then
    -- BEFORE the insert, so a refused request writes no client row.
    return query select v_gate, null::uuid, null::timestamptz, null::timestamptz,
                        null::integer, null::uuid, null::timestamptz, null::uuid,
                        null::text, null::text, null::timestamptz, null::timestamptz;
    return;
  end if;

  -- =====================================================================
  -- G1 / CODEX P1 + P2 — THE PRACTITIONER IS SETTLED BEFORE ANY CLIENT ROW
  -- EXISTS, AND UNDER THE LOCK `assert_new_client_admission` ALREADY HOLDS.
  -- =====================================================================
  --
  -- TWO DEFECTS SHARED ONE CAUSE: this wrapper forwarded `p_practitioner_id`
  -- to the delegate without ever examining it, and it created the client
  -- FIRST.
  --
  -- P1, the switch race. The delegate checked only structural capacity, so an
  -- operator disabling `practitioner_capacity_booking_enabled` (0136) after
  -- the TypeScript check but before this transaction won the studio lock left
  -- the practitioner accepted and the booking committed. An application check
  -- cannot close that window; only a check inside this transaction can.
  --
  -- P2, the orphan client. The delegate RETURNS `invalid_practitioner` or
  -- `not_eligible` rather than raising -- deliberately, because the invited
  -- path needs a definite answer rather than an aborted transaction. But a
  -- returned refusal does not undo work already done, so a client row
  -- (contact details, and possibly SMS consent) committed while no appointment
  -- was created and the visitor saw an error.
  --
  -- Both are answered by refusing HERE, before the resolve-or-create below,
  -- which is the same placement and the same reason as the admission gate
  -- immediately above.
  --
  -- WHY THIS IS AIRTIGHT RATHER THAN MERELY NARROWER: the mutations that could
  -- invalidate a practitioner mid-transaction both serialise on the studios
  -- row. `set_practitioner_active` and the service-eligibility writer each
  -- begin with `lock_studio_and_assert_owner`, which is
  -- `perform 1 from public.studios where id = $1 for update` (0150:47). This
  -- transaction already holds that row, so no deactivation and no unpin can
  -- commit between this gate and the delegate's own re-check. The delegate
  -- cannot reach a different verdict, so it cannot reject after the insert.
  --
  -- The checks are the delegate's own, deliberately duplicated rather than
  -- reworded: `validate_public_booking_slot_v2` (0222) uses exactly this
  -- active-practitioner test and exactly this list-exists-then-membership
  -- eligibility rule. Two engines answering one question must answer it the
  -- same way.
  --
  -- The invited branch passes NULL (the caller nulls it; an offer already names
  -- its practitioner), so applying this unconditionally changes nothing there
  -- while keeping the refusal total rather than branch-dependent.
  if p_practitioner_id is not null then
    -- 0416: owner switch AND (capacity off OR booking on); was booking-on only.
    if not coalesce(
      (select coalesce(s.public_practitioner_choice_enabled, false)
              and (not s.practitioner_capacity_enabled
                   or coalesce(s.practitioner_capacity_booking_enabled, false))
         from public.studios s where s.id = p_studio_id), false) then
      return query select 'practitioner_assignment_disabled'::text,
                          null::uuid, null::timestamptz, null::timestamptz,
                          null::integer, null::uuid, null::timestamptz, null::uuid,
                          null::text, null::text, null::timestamptz, null::timestamptz;
      return;
    end if;

    if not exists (
      select 1 from public.practitioners pr
       where pr.id = p_practitioner_id
         and pr.studio_id = p_studio_id
         and pr.active = true
         -- 0416: refused before any client row is written (see header item 4).
         and coalesce(pr.display_name, '') !~ '[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+'
    ) then
      return query select 'invalid_practitioner'::text,
                          null::uuid, null::timestamptz, null::timestamptz,
                          null::integer, null::uuid, null::timestamptz, null::uuid,
                          null::text, null::text, null::timestamptz, null::timestamptz;
      return;
    end if;

    -- Eligibility is enforced only when the service HAS a list, matching 0222
    -- and 0170: a studio that never configured `service_practitioners` keeps
    -- working.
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
      return query select 'not_eligible'::text,
                          null::uuid, null::timestamptz, null::timestamptz,
                          null::integer, null::uuid, null::timestamptz, null::uuid,
                          null::text, null::text, null::timestamptz, null::timestamptz;
      return;
    end if;

    -- P3, THE ORPHAN CLIENT FROM AN UNAVAILABLE SLOT.
    --
    -- The three checks above prove the practitioner is ASSIGNABLE. None of them
    -- says their slot is still FREE. If it is taken between the action's
    -- re-verification and this transaction winning the studio lock, the
    -- delegate answers `time_unavailable` — RETURNED, not raised — so the
    -- insert below would already have committed a client row with its contact
    -- details and any SMS consent, and no appointment would exist. That is the
    -- same orphan the P2 gate closed for identity and eligibility, reached
    -- through availability instead.
    --
    -- The authority is the delegate's OWN validator, duplicated here exactly as
    -- the identity and eligibility checks are, and the end instant is derived
    -- the way the command derives it: the service's duration from p_starts_at.
    -- A missing or non-positive duration is left to the delegate rather than
    -- invented into a refusal here.
    select sv.default_duration_minutes
      into v_pre_dur
      from public.services sv
     where sv.id = p_service_id
       and sv.studio_id = p_studio_id;

    if v_pre_dur is not null and v_pre_dur > 0 then
      v_pre_ends := p_starts_at + make_interval(mins => v_pre_dur);
      v_pre_avail := public.validate_public_booking_slot_v2(
        p_studio_id, p_practitioner_id, p_service_id, p_starts_at, v_pre_ends
      );
      if v_pre_avail is distinct from 'ok' then
        return query select v_pre_avail,
                            null::uuid, null::timestamptz, null::timestamptz,
                            null::integer, null::uuid, null::timestamptz, null::uuid,
                            null::text, null::text, null::timestamptz, null::timestamptz;
        return;
      end if;
    end if;
  elsif p_entry_id is null
    and coalesce(
      (select s.practitioner_capacity_booking_enabled
         from public.studios s where s.id = p_studio_id), false)
  then
    -- G1 / CODEX P2 — "ANY AVAILABLE" IS RESOLVED BEFORE THE CLIENT EXISTS.
    --
    -- The delegate now resolves an unspecified practitioner to someone
    -- eligible and actually free, and REFUSES with
    -- `no_practitioner_available` when nobody is. That refusal is returned
    -- rather than raised, so reaching it after the resolve-or-create below
    -- would commit a client row -- contact details, possibly SMS consent --
    -- for a booking that never happened. That is the same orphan this gate
    -- was built to prevent, arriving by a path the gate did not cover,
    -- because the gate only looked at a SUBMITTED id.
    --
    -- Asking the shared resolver here is safe and not merely narrower: this
    -- transaction already holds the studios row lock via
    -- `assert_new_client_admission`, and every writer that could change the
    -- answer -- `set_practitioner_active` and the service-eligibility writer --
    -- takes that same row (0150:47). The appointment writers serialise on the
    -- studio capacity advisory lock the delegate itself acquires. So the
    -- delegate cannot reach a different verdict than this check.
    --
    -- The ANSWER is deliberately discarded: only its existence is needed here.
    -- The delegate resolves again and re-validates at the transaction
    -- boundary, which is where the authority belongs; caching the id across
    -- that boundary would be trusting a value read before the delegate's own
    -- locks.
    if public.resolve_public_any_available_practitioner(
         p_studio_id,
         p_service_id,
         p_starts_at,
         p_starts_at + make_interval(mins => coalesce(
           (select sv.default_duration_minutes from public.services sv
             where sv.id = p_service_id and sv.studio_id = p_studio_id), 0))
       ) is null
    then
      return query select 'no_practitioner_available'::text,
                          null::uuid, null::timestamptz, null::timestamptz,
                          null::integer, null::uuid, null::timestamptz, null::uuid,
                          null::text, null::text, null::timestamptz, null::timestamptz;
      return;
    end if;
  end if;

  -- ===================================================================
  -- ONE SUBTRANSACTION AROUND THE CLIENT INSERT **AND** THE DELEGATE.
  -- ===================================================================
  --
  -- Codex P2 4266252488, measured before it was fixed: a refused booking
  -- committed a client row -- contact details AND `sms_consent_at` /
  -- `sms_consent_source` -- for an appointment that never happened.
  --
  --   PROBE         result=time_unavailable client_id=non-null
  --   CONSENT-PROBE result=time_unavailable client_id=non-null
  --                 has_consent=true source=public_booking
  --
  -- The mechanism is that every refusal in this tree is RETURNED as a result
  -- row rather than raised. A returned refusal is not an error, so the
  -- transaction commits whatever was written before it -- and the insert below
  -- happens before the delegate that refuses.
  --
  -- WHY THE BLOCK HAS TO START HERE AND NOT AT THE DELEGATE. A plpgsql
  -- exception block rolls back only to the start of ITS OWN block. Wrapping
  -- just the delegate call would catch the refusal and undo NOTHING, because
  -- the client row was inserted earlier in the function. That is the tempting
  -- patch, it looks correct, and it would pass every test that existed when
  -- this was written. The insert and the delegate must be inside the same
  -- block.
  --
  -- A PRE-CHECK WAS REJECTED as the fix. At this point the transaction holds
  -- the studios row lock but NOT the studio capacity advisory lock, which the
  -- delegate acquires; so a pre-check could still be overtaken between here and
  -- there, turning a deterministic leak into a race. Undo is total; a pre-check
  -- has to enumerate what to undo, and the next column added to the insert
  -- below is the one it forgets.
  begin
  if v_client_id is null then
    -- RE-RESOLVE UNDER THE LOCK. The caller's own lookup ran before this
    -- transaction, so another booking could have created this client since. The
    -- studios row lock taken above serialises same-studio bookings, which is why
    -- a plain lookup-then-insert is safe here and the application's 23505
    -- unique-violation race cannot occur inside this command.
    --
    -- `normalized_email` is the generated column the uniqueness is built on, so
    -- matching on it is matching on exactly what would collide.
    select c.id, c.archived_at is not null
      into v_client_id, v_archived
      from public.clients c
     where c.studio_id = p_studio_id
       and c.normalized_email = case
             when p_client_email is null or btrim(p_client_email) = '' then null
             else lower(btrim(p_client_email))
           end
     limit 1;

    -- An ARCHIVED client is the application's existing refusal, kept verbatim so
    -- the caller can log it exactly as it does today rather than resurrecting a
    -- client nobody asked to restore.
    if coalesce(v_archived, false) then
      return query select 'archived_client_collision'::text,
                          null::uuid, null::timestamptz, null::timestamptz,
                          null::integer, null::uuid, null::timestamptz, null::uuid,
                          null::text, null::text, null::timestamptz, null::timestamptz;
      return;
    end if;

    if v_client_id is null then
      -- THE RACE IS REAL, BECAUSE NOT EVERY CLIENT WRITER TAKES THIS LOCK.
      --
      -- The studios row lock serialises this command against other transactions
      -- that acquire it - and the practitioner "Add Client" surface
      -- (app/(app)/clients/new/actions.ts) does not. It inserts straight into
      -- `clients`, so it can land between the lookup above and the insert below
      -- and raise 23505 on the unique email index.
      --
      -- An uncaught exception here would abort the whole RPC, and on the
      -- invitation path the redemption is ALREADY COMMITTED from an earlier
      -- request - leaving an invitation spent with no booking outcome from the
      -- transaction that owns it. So the collision is caught and answered.
      begin
        insert into public.clients (
          studio_id, name, email, phone, sms_consent_at, sms_consent_source
        )
        values (
          p_studio_id, p_client_name, p_client_email, p_client_phone,
          p_sms_consent_at,
          case when p_sms_consent_at is null then null else 'public_booking' end
        )
        returning id into v_client_id;
        -- ONLY HERE. A row the caller supplied, or one the lookup above or the
        -- unique-violation re-read below adopted, was NOT created by this
        -- transaction -- and undoing a pre-existing client would be a worse bug
        -- than the leak this fixes.
        v_created_client := true;
      exception
        when unique_violation then
          -- RE-READ THE WINNER, and distinguish active from archived exactly as
          -- the application contract did before this moved into the database.
          select c.id, c.archived_at is not null
            into v_client_id, v_archived
            from public.clients c
           where c.studio_id = p_studio_id
             and c.normalized_email = case
                   when p_client_email is null or btrim(p_client_email) = '' then null
                   else lower(btrim(p_client_email))
                 end
           limit 1;

          if coalesce(v_archived, false) then
            return query select 'archived_client_collision'::text,
                                null::uuid, null::timestamptz, null::timestamptz,
                                null::integer, null::uuid, null::timestamptz, null::uuid,
                                null::text, null::text, null::timestamptz, null::timestamptz;
            return;
          end if;

          -- The index said a row exists and the re-read cannot see it, so the
          -- collision was on something this command does not own. Answer
          -- definitely rather than raising: the caller must be able to tell a
          -- spent invitation apart from an unknown failure.
          if v_client_id is null then
            return query select 'client_not_created'::text,
                                null::uuid, null::timestamptz, null::timestamptz,
                                null::integer, null::uuid, null::timestamptz, null::uuid,
                                null::text, null::text, null::timestamptz, null::timestamptz;
            return;
          end if;
      end;
    end if;
  end if;

  -- THE AUTHORITATIVE PROFILE of whichever row won, read after the id settles:
  -- the one the caller resolved, the one the pre-insert lookup found, the one the
  -- unique-violation re-read adopted, or the one this command created. The caller
  -- must not keep using the submission's values for a row it did not create.
  select c.name, c.phone, c.sms_consent_at, c.sms_opted_out_at
    into v_name, v_phone, v_consent_at, v_opted_out_at
    from public.clients c
   where c.id = v_client_id;

  if p_entry_id is null then
    select c.result, c.appointment_id, c.starts_at, c.ends_at,
           c.duration_minutes, c.practitioner_id, c.created_at
      into v_result, v_appt_id, v_starts, v_ends, v_dur, v_pract, v_appt_created
      from public.create_public_appointment_v2(
             p_studio_id, v_client_id, p_service_id, p_starts_at,
             p_cancellation_token_hash, p_notes, p_referral_source,
             -- THE ONE CHANGE THAT MATTERS. Everything above this line is
             -- 0204 verbatim: the admission decision, the resolve-or-create,
             -- the unique-violation re-read and the authoritative client
             -- fields. Only the delegate changes, and only on this branch.
             p_practitioner_id
           ) c;
  else
    -- 0195 already takes the studios row lock and converts the entry in the same
    -- transaction, so the admission decision above simply precedes it.
    --
    -- THE INVITED BRANCH IS DELIBERATELY NOT PRACTITIONER-AWARE.
    -- `create_waitlist_public_appointment` takes no practitioner, and an
    -- invited booking is a redemption of a specific offer rather than a free
    -- choice of clinician — the offer did not name one. Passing a practitioner
    -- here would be silently discarded, so the form does not offer the picker
    -- on an invited booking and `p_practitioner_id` is ignored on this path.
    -- Making invited bookings practitioner-aware is a WAIT-round question
    -- (v4 reserves the practitioner at round launch), not a G1 one.
    select c.result, c.appointment_id, c.starts_at, c.ends_at,
           c.duration_minutes, c.practitioner_id, c.created_at
      into v_result, v_appt_id, v_starts, v_ends, v_dur, v_pract, v_appt_created
      from public.create_waitlist_public_appointment(
             p_studio_id, v_client_id, p_service_id, p_starts_at,
             p_cancellation_token_hash, p_entry_id, p_notes, p_referral_source
           ) c;
  end if;

  -- THE ROLLBACK. A refusal that arrives after THIS transaction created the
  -- client row must undo it, and raising is how a plpgsql subtransaction is
  -- told to. The verdict rides out in the message so the refusal is still
  -- RETURNED and this function's signature is unchanged -- callers keep reading
  -- a result row, not catching an exception.
  --
  -- A PRE-EXISTING client plus a refusal is NOT rolled back: there is nothing
  -- of ours to undo, and the caller still gets today's answer with the client
  -- fields intact. That is what `v_created_client` buys.
  -- THE REFUSAL TEST IS "NO APPOINTMENT", NOT A SUCCESS STRING.
  --
  -- This first read `v_result <> 'created'`, which silently treated every
  -- successful INVITED booking as a refusal: `create_public_appointment_v2`
  -- signals success as 'created' but `create_waitlist_public_appointment`
  -- (0195) signals it as 'created_and_converted'. So the raise fired on
  -- success, rolled back the conversion, and the invitation ended 'closed'
  -- instead of 'booked' -- caught by
  -- tests/db/waitlist-recipient-journey.db.test.ts, on exactly the path this
  -- file's own atomicity tests record as uncovered for want of a waitlist
  -- fixture. Enumerating success strings is what broke; asking the delegates'
  -- shared output is what cannot.
  --
  -- Both delegates return a non-null `appointment_id` if and only if they
  -- created one, and 0195 guards explicitly against a success with no id. So
  -- "no appointment" is the delegate-agnostic statement of "nothing was
  -- booked", and it is what decides whether a client row this transaction
  -- created has to be undone.
  if v_appt_id is null and v_created_client then
    raise exception 'hone_refused:%', v_result using errcode = 'HB225';
  end if;
  exception
    when sqlstate 'HB225' then
      -- The subtransaction is rolled back, so the client row and its consent
      -- columns no longer exist. Every client field is therefore NULL:
      -- returning the profile read a few lines above would describe a row that
      -- is gone.
      return query select split_part(sqlerrm, ':', 2)::text,
                          null::uuid, null::timestamptz, null::timestamptz,
                          null::integer, null::uuid, null::timestamptz,
                          null::uuid, null::text, null::text,
                          null::timestamptz, null::timestamptz;
      return;
  end;

  return query select v_result, v_appt_id, v_starts, v_ends, v_dur, v_pract,
                      v_appt_created, v_client_id, v_name, v_phone,
                      v_consent_at, v_opted_out_at;
end;
$$;

revoke execute on function public.create_public_appointment_v2(uuid, uuid, uuid, timestamptz, text, text, text, uuid) from public;
revoke execute on function public.create_public_appointment_v2(uuid, uuid, uuid, timestamptz, text, text, text, uuid) from anon;
revoke execute on function public.create_public_appointment_v2(uuid, uuid, uuid, timestamptz, text, text, text, uuid) from authenticated;
revoke execute on function public.create_public_appointment_v2(uuid, uuid, uuid, timestamptz, text, text, text, uuid) from service_role;
grant execute on function public.create_public_appointment_v2(uuid, uuid, uuid, timestamptz, text, text, text, uuid) to service_role;
revoke execute on function public.create_public_appointment_for_new_client_v2(uuid, uuid, text, text, text, timestamptz, uuid, timestamptz, text, boolean, text, text, uuid, uuid) from public;
revoke execute on function public.create_public_appointment_for_new_client_v2(uuid, uuid, text, text, text, timestamptz, uuid, timestamptz, text, boolean, text, text, uuid, uuid) from anon;
revoke execute on function public.create_public_appointment_for_new_client_v2(uuid, uuid, text, text, text, timestamptz, uuid, timestamptz, text, boolean, text, text, uuid, uuid) from authenticated;
revoke execute on function public.create_public_appointment_for_new_client_v2(uuid, uuid, text, text, text, timestamptz, uuid, timestamptz, text, boolean, text, text, uuid, uuid) from service_role;
grant execute on function public.create_public_appointment_for_new_client_v2(uuid, uuid, text, text, text, timestamptz, uuid, timestamptz, text, boolean, text, text, uuid, uuid) to service_role;

commit;
