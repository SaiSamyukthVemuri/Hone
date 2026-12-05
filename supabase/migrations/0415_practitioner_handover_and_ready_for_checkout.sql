-- 0415 (HON-48 / HON-44, Sam's decisions 5 Dec 2026): practitioner handover, Ready for checkout, and
-- completion by the assigned practitioner.
--
-- 1. HANDOVER. An active practitioner (or an owner) hands a CONFIRMED appointment they are assigned to over
--    to an active, eligible teammate in the same studio, without owner approval. One command does the whole
--    change in one transaction: it locks, checks, reassigns, writes the handover log row, the appointment_audit
--    row and the owner's in-app notification. Any refusal or error writes none of them; if the log or the
--    notification cannot be written, the reassignment rolls back with it.
--      * concurrency: the studio row and the capacity lock serialise it with every move/booking command, the
--        appointment row is locked, and the caller states which practitioner it expects to replace (a
--        compare-and-set): of two racing handovers the second answers stale_appointment.
--      * retries: the caller sends a request key. A repeat with the same key answers the ORIGINAL handover
--        (already_handed_over) and writes nothing, so a retry never produces a second log row or notification.
--      * availability: the unchanged booked interval is re-validated for the new practitioner with the same
--        validator the move command uses, and the per-resource exclusion constraint stays the final authority
--        (a 23P01 aborts the whole transaction).
--      * authorship: only appointments.practitioner_id changes. Sessions, blocks and notes keep their author;
--        start_session (0241) always opens the covering practitioner's OWN session, so nothing is relabelled.
--    Unlike move_appointment_core it accepts an appointment whose start has passed: a same-day handover of a
--    visit already under way is the covering case.
-- 2. READY FOR CHECKOUT. The assigned practitioner (or an owner) marks a COMPLETED visit ready for checkout.
--    One row per appointment; repeats are no-ops. The owner gets one notification. Payment stays owner-only:
--    nothing here reads or writes anything financial. Members can read the rows, so a future front desk
--    projection can join them.
-- 3. COMPLETION. mark_appointment_complete (0175) now requires the caller to be the appointment's assigned
--    practitioner or an owner (decision 3 of 1 Nov, the DB half #1315 deferred to the held 0277, which this
--    supersedes). A covering practitioner completes once a handover assigns the visit to them; an unrelated
--    practitioner is refused. An UNASSIGNED appointment is owner-only (one clause, pinned by test).
--
-- Grants: both new commands are SECURITY DEFINER, resolve the actor from auth.uid() (never from a
-- parameter), are revoked from public, anon, authenticated and service_role by name and granted to
-- authenticated only. No role holds a write grant on either new table.
begin;
set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
-- Every reference is a composite same-studio FK (the 0094 convention), so a row can never name another studio's
-- appointment or practitioner. The log is history: its appointment and practitioner FKs are NO ACTION (checked
-- at the end of the statement), so an appointment or practitioner with handovers cannot be deleted on its own,
-- while deleting the whole studio (which appointment_audit's RESTRICT FKs already guard) still cascades.
create table if not exists public.appointment_handovers (
  id                       uuid primary key default gen_random_uuid(),
  studio_id                uuid not null references public.studios(id) on delete cascade,
  appointment_id           uuid not null,
  actor_practitioner_id    uuid not null,
  previous_practitioner_id uuid,
  new_practitioner_id      uuid not null,
  request_key              uuid not null,
  created_at               timestamptz not null default now(),
  constraint appointment_handovers_appointment_same_studio_fk foreign key (appointment_id, studio_id)
    references public.appointments (id, studio_id),
  constraint appointment_handovers_actor_same_studio_fk foreign key (actor_practitioner_id, studio_id)
    references public.practitioners (id, studio_id),
  constraint appointment_handovers_previous_same_studio_fk foreign key (previous_practitioner_id, studio_id)
    references public.practitioners (id, studio_id),
  constraint appointment_handovers_new_same_studio_fk foreign key (new_practitioner_id, studio_id)
    references public.practitioners (id, studio_id),
  constraint appointment_handovers_changes_practitioner
    check (previous_practitioner_id is distinct from new_practitioner_id),
  constraint appointment_handovers_request_key_uniq unique (studio_id, request_key)
);
create index if not exists appointment_handovers_appointment_idx
  on public.appointment_handovers (appointment_id, created_at desc);
create index if not exists appointment_handovers_studio_created_idx
  on public.appointment_handovers (studio_id, created_at desc);
comment on table public.appointment_handovers is
  '0415. Append-only log of practitioner handovers. Written only by hand_over_appointment, in the same transaction as the reassignment. Owners read it.';

create table if not exists public.appointment_checkout_ready (
  appointment_id            uuid primary key,
  studio_id                 uuid not null references public.studios(id) on delete cascade,
  marked_by_practitioner_id uuid not null,
  marked_at                 timestamptz not null default now(),
  constraint appointment_checkout_ready_appointment_same_studio_fk foreign key (appointment_id, studio_id)
    references public.appointments (id, studio_id) on delete cascade,
  constraint appointment_checkout_ready_marker_same_studio_fk foreign key (marked_by_practitioner_id, studio_id)
    references public.practitioners (id, studio_id)
);
create index if not exists appointment_checkout_ready_studio_idx
  on public.appointment_checkout_ready (studio_id, marked_at desc);
comment on table public.appointment_checkout_ready is
  '0415. A completed visit the practitioner marked ready for checkout. Written only by mark_appointment_ready_for_checkout. No financial data.';

alter table public.appointment_handovers enable row level security;
alter table public.appointment_checkout_ready enable row level security;

drop policy if exists appointment_handovers_owner_select on public.appointment_handovers;
create policy appointment_handovers_owner_select on public.appointment_handovers
  for select to authenticated
  using (public.is_studio_owner(appointment_handovers.studio_id));

drop policy if exists appointment_checkout_ready_member_select on public.appointment_checkout_ready;
create policy appointment_checkout_ready_member_select on public.appointment_checkout_ready
  for select to authenticated
  using (public.is_studio_member(appointment_checkout_ready.studio_id));

revoke all on public.appointment_handovers from public, anon, authenticated, service_role;
revoke all on public.appointment_checkout_ready from public, anon, authenticated, service_role;
grant select on public.appointment_handovers to authenticated;
grant select on public.appointment_checkout_ready to authenticated;

-- A Ready for checkout mark is only true of a COMPLETED visit. Any change that takes the appointment out of
-- `completed` (today: the owner's revert_appointment_outcome, 0173/0177) removes the mark in the same
-- transaction, so a reversed completion never leaves a stale "ready" (Codex P2 on #1976). A trigger, not an edit
-- of each command, so a future reversal path is covered too. It fires only on that one transition.
create or replace function public.appointment_checkout_ready_clear_on_reopen()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  delete from public.appointment_checkout_ready r
   where r.appointment_id = new.id and r.studio_id = new.studio_id;
  return null;
end;
$$;

drop trigger if exists appointment_checkout_ready_clear_on_reopen_trg on public.appointments;
create trigger appointment_checkout_ready_clear_on_reopen_trg
  after update of status on public.appointments
  for each row
  when (old.status = 'completed' and new.status is distinct from 'completed')
  execute function public.appointment_checkout_ready_clear_on_reopen();

-- ---------------------------------------------------------------------------
-- hand_over_appointment
-- ---------------------------------------------------------------------------
create or replace function public.hand_over_appointment(
  p_appointment_id           uuid,
  p_studio_id                uuid,
  p_target_practitioner_id   uuid,
  p_expected_practitioner_id uuid,
  p_request_key              uuid
)
returns table (result text, handover_id uuid)
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_uid       uuid := auth.uid();
  v_cap       boolean;
  v_book      boolean;
  v_tz        text;
  v_actor     public.practitioners%rowtype;
  v_target    public.practitioners%rowtype;
  v_appt      public.appointments%rowtype;
  v_prior     public.appointment_handovers%rowtype;
  v_avail     text;
  v_id        uuid;
  v_prev_name text;
  v_client    text;
begin
  if v_uid is null or p_appointment_id is null or p_studio_id is null
     or p_target_practitioner_id is null or p_request_key is null then
    return query select 'not_authorized'::text, null::uuid;
    return;
  end if;

  -- Same lock order as move_appointment_core: studio row, capacity lock, appointment row.
  select coalesce(s.practitioner_capacity_enabled, false),
         coalesce(s.practitioner_capacity_booking_enabled, false),
         s.timezone
    into v_cap, v_book, v_tz
    from public.studios s
   where s.id = p_studio_id
   for update;
  if not found then
    return query select 'not_authorized'::text, null::uuid;
    return;
  end if;
  perform public.acquire_studio_capacity_lock(p_studio_id);

  -- The actor is the caller's own active membership of THIS studio, locked against a concurrent deactivation.
  select * into v_actor
    from public.practitioners pr
   where pr.user_id = v_uid and pr.studio_id = p_studio_id and pr.active = true
     and pr.role in ('owner', 'practitioner')
   for share;
  if not found then
    return query select 'not_authorized'::text, null::uuid;
    return;
  end if;

  select * into v_appt
    from public.appointments a
   where a.id = p_appointment_id and a.studio_id = p_studio_id
   for update;
  if not found then
    return query select 'appointment_not_found'::text, null::uuid;
    return;
  end if;

  -- A retry of a handover that already committed answers the original, before the compare-and-set below
  -- (which the committed handover itself would now fail).
  select * into v_prior
    from public.appointment_handovers h
   where h.studio_id = p_studio_id and h.request_key = p_request_key;
  if found then
    if v_prior.appointment_id = p_appointment_id
       and v_prior.actor_practitioner_id = v_actor.id
       and v_prior.new_practitioner_id = p_target_practitioner_id then
      return query select 'already_handed_over'::text, v_prior.id;
    else
      return query select 'request_key_reused'::text, null::uuid;
    end if;
    return;
  end if;

  if v_appt.practitioner_id is distinct from p_expected_practitioner_id then
    return query select 'stale_appointment'::text, null::uuid;
    return;
  end if;

  if v_appt.status <> 'confirmed' then
    return query select 'appointment_not_open'::text, null::uuid;
    return;
  end if;

  -- Who may hand it over: the practitioner it is assigned to, or an owner.
  if v_actor.role <> 'owner' and v_appt.practitioner_id is distinct from v_actor.id then
    return query select 'not_authorized'::text, null::uuid;
    return;
  end if;

  if p_target_practitioner_id is not distinct from v_appt.practitioner_id then
    return query select 'same_practitioner'::text, null::uuid;
    return;
  end if;

  -- To whom: an active owner or practitioner of THIS studio, locked against a concurrent deactivation.
  select * into v_target
    from public.practitioners pr
   where pr.id = p_target_practitioner_id and pr.studio_id = p_studio_id and pr.active = true
     and pr.role in ('owner', 'practitioner')
   for share;
  if not found then
    return query select 'invalid_practitioner'::text, null::uuid;
    return;
  end if;

  -- Eligibility in BOTH capacity modes (the validator below checks it only with capacity on): when the
  -- service names any eligible practitioners, the target must be one of them.
  if v_appt.service_id is not null
     and exists (select 1 from public.service_practitioners sp where sp.service_id = v_appt.service_id)
     and not exists (
       select 1 from public.service_practitioners sp
        where sp.service_id = v_appt.service_id and sp.practitioner_id = p_target_practitioner_id
     ) then
    return query select 'not_eligible'::text, null::uuid;
    return;
  end if;

  if v_cap and not v_book then
    return query select 'booking_paused'::text, null::uuid;
    return;
  end if;

  -- Availability and conflicts for the new practitioner over the UNCHANGED interval.
  v_avail := public.validate_appointment_availability(
    p_studio_id, p_target_practitioner_id, v_appt.service_id,
    v_appt.starts_at, v_appt.ends_at, v_appt.id, false
  );
  if v_avail <> 'ok' then
    return query select v_avail, null::uuid;
    return;
  end if;

  update public.appointments
     set practitioner_id = p_target_practitioner_id,
         updated_at      = now()
   where id = v_appt.id and studio_id = p_studio_id;

  insert into public.appointment_handovers (
    studio_id, appointment_id, actor_practitioner_id, previous_practitioner_id, new_practitioner_id, request_key
  ) values (
    p_studio_id, v_appt.id, v_actor.id, v_appt.practitioner_id, p_target_practitioner_id, p_request_key
  )
  returning id into v_id;

  insert into public.appointment_audit (appointment_id, actor_type, actor_id, action, details)
  values (
    v_appt.id, 'practitioner', v_actor.id, 'reassigned',
    jsonb_build_object(
      'source', 'practitioner_handover_command',
      'handover_id', v_id,
      'previous_practitioner_id', v_appt.practitioner_id,
      'new_practitioner_id', p_target_practitioner_id,
      'starts_at', v_appt.starts_at,
      'ends_at', v_appt.ends_at
    )
  );

  -- The owner's notification: owner-only event type, one row per handover (deduped on the handover id).
  -- Names come from display names with a neutral fallback, never an email.
  select nullif(btrim(pr.display_name), '') into v_prev_name
    from public.practitioners pr where pr.id = v_appt.practitioner_id;
  select coalesce(nullif(btrim(c.preferred_name), ''), c.name) into v_client
    from public.clients c where c.id = v_appt.client_id;

  insert into public.practitioner_notifications (
    studio_id, practitioner_id, event_type, title, body, appointment_id, client_id, href, dedupe_key
  ) values (
    p_studio_id, null, 'appointment_handed_over', 'Appointment handed over',
    format('%s handed over %s on %s from %s to %s.',
      coalesce(nullif(btrim(v_actor.display_name), ''), 'A teammate'),
      coalesce(case when v_client is null then null else v_client || '''s appointment' end, 'an appointment'),
      to_char(v_appt.starts_at at time zone coalesce(v_tz, 'UTC'), 'Dy DD Mon, HH24:MI'),
      coalesce(v_prev_name, case when v_appt.practitioner_id is null then 'no one' else 'a teammate' end),
      coalesce(nullif(btrim(v_target.display_name), ''), 'a teammate')),
    v_appt.id, v_appt.client_id, '/calendar/' || v_appt.id::text,
    'appointment-handover:' || v_id::text
  )
  on conflict (studio_id, dedupe_key) where dedupe_key is not null do nothing;

  return query select 'handed_over'::text, v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- mark_appointment_ready_for_checkout
-- ---------------------------------------------------------------------------
create or replace function public.mark_appointment_ready_for_checkout(
  p_appointment_id uuid,
  p_studio_id      uuid
)
returns text
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_uid    uuid := auth.uid();
  v_actor  public.practitioners%rowtype;
  v_appt   public.appointments%rowtype;
  v_client text;
begin
  if v_uid is null or p_appointment_id is null or p_studio_id is null then
    return 'not_authorized';
  end if;

  select * into v_actor
    from public.practitioners pr
   where pr.user_id = v_uid and pr.studio_id = p_studio_id and pr.active = true
     and pr.role in ('owner', 'practitioner')
   for share;
  if not found then
    return 'not_authorized';
  end if;

  select * into v_appt
    from public.appointments a
   where a.id = p_appointment_id and a.studio_id = p_studio_id
   for update;
  if not found then
    return 'appointment_not_found';
  end if;

  if v_actor.role <> 'owner' and v_appt.practitioner_id is distinct from v_actor.id then
    return 'not_authorized';
  end if;

  if v_appt.status <> 'completed' then
    return 'not_completed';
  end if;

  insert into public.appointment_checkout_ready (appointment_id, studio_id, marked_by_practitioner_id)
  values (v_appt.id, p_studio_id, v_actor.id)
  on conflict (appointment_id) do nothing;
  if not found then
    return 'already_marked';
  end if;

  select coalesce(nullif(btrim(c.preferred_name), ''), c.name) into v_client
    from public.clients c where c.id = v_appt.client_id;

  insert into public.practitioner_notifications (
    studio_id, practitioner_id, event_type, title, body, appointment_id, client_id, href, dedupe_key
  ) values (
    p_studio_id, null, 'appointment_ready_for_checkout', 'Ready for checkout',
    format('%s marked %s ready for checkout.',
      coalesce(nullif(btrim(v_actor.display_name), ''), 'A teammate'),
      coalesce(case when v_client is null then null else v_client || '''s visit' end, 'a visit')),
    v_appt.id, v_appt.client_id, '/calendar/' || v_appt.id::text,
    'ready-for-checkout:' || v_appt.id::text
  )
  on conflict (studio_id, dedupe_key) where dedupe_key is not null do nothing;

  return 'marked';
end;
$$;

-- ---------------------------------------------------------------------------
-- mark_appointment_complete: 0175's body plus the assignment rule.
-- ---------------------------------------------------------------------------
create or replace function public.mark_appointment_complete(
  p_appointment_id  uuid,
  p_studio_id       uuid,
  p_practitioner_id uuid
) returns void
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_status   text;
  v_starts_at timestamptz;
  v_assigned uuid;
  v_role     text;
begin
  select p.role into v_role
    from public.practitioners p
   where p.id = p_practitioner_id and p.studio_id = p_studio_id and p.active = true;
  if not found then
    raise exception 'practitioner is not an active member of this studio'
      using errcode = '42501';
  end if;

  select a.status, a.starts_at, a.practitioner_id into v_status, v_starts_at, v_assigned
  from public.appointments a
  where a.id = p_appointment_id and a.studio_id = p_studio_id
  for update;
  if not found then
    raise exception 'appointment not found' using errcode = 'P0002';
  end if;
  -- 0415: the owner completes any appointment of the studio; anyone else only one assigned to them. An
  -- UNASSIGNED appointment is owner-only (the "v_assigned is null" arm; pending Sam's decision).
  if v_role <> 'owner' and (v_assigned is null or v_assigned <> p_practitioner_id) then
    raise exception 'only the assigned practitioner or an owner can complete this appointment'
      using errcode = '42501';
  end if;
  if v_status <> 'confirmed' then
    raise exception 'appointment is not confirmed (current: %)', v_status using errcode = 'P0002';
  end if;
  -- B6: the visit must have STARTED. It need not have ended.
  if v_starts_at > now() then
    raise exception 'appointment has not started yet' using errcode = 'P0002';
  end if;

  update public.appointments a
     set status = 'completed', updated_at = now()
   where a.id = p_appointment_id and a.studio_id = p_studio_id;

  insert into public.appointment_audit (
    appointment_id, actor_type, actor_id, action, details
  ) values (
    p_appointment_id, 'practitioner', p_practitioner_id, 'marked_complete',
    jsonb_build_object('marked_at', now())
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Privileges: revoke by name from every role, then grant exactly what is intended.
-- ---------------------------------------------------------------------------
revoke all on function public.appointment_checkout_ready_clear_on_reopen() from public, anon, authenticated, service_role;

revoke all on function public.hand_over_appointment(uuid, uuid, uuid, uuid, uuid) from public;
revoke all on function public.hand_over_appointment(uuid, uuid, uuid, uuid, uuid) from anon;
revoke all on function public.hand_over_appointment(uuid, uuid, uuid, uuid, uuid) from authenticated;
revoke all on function public.hand_over_appointment(uuid, uuid, uuid, uuid, uuid) from service_role;
grant execute on function public.hand_over_appointment(uuid, uuid, uuid, uuid, uuid) to authenticated;

revoke all on function public.mark_appointment_ready_for_checkout(uuid, uuid) from public;
revoke all on function public.mark_appointment_ready_for_checkout(uuid, uuid) from anon;
revoke all on function public.mark_appointment_ready_for_checkout(uuid, uuid) from authenticated;
revoke all on function public.mark_appointment_ready_for_checkout(uuid, uuid) from service_role;
grant execute on function public.mark_appointment_ready_for_checkout(uuid, uuid) to authenticated;

revoke execute on function public.mark_appointment_complete(uuid, uuid, uuid) from public;
revoke execute on function public.mark_appointment_complete(uuid, uuid, uuid) from anon;
revoke execute on function public.mark_appointment_complete(uuid, uuid, uuid) from authenticated;
grant execute on function public.mark_appointment_complete(uuid, uuid, uuid) to service_role;

commit;
