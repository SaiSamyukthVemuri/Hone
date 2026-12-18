-- 0560 (HON-48, O6 step 6): practitioner handover with an owner notification. Salvaged from #1976 (0415, never applied),
-- handover only: #1976's Ready for checkout and assigned-only completion are NOT here; each waits on a product decision.
-- Sam adopted the permission on 22 Nov 2026: the practitioner assigned to a confirmed appointment may hand it over to a
-- teammate without owner approval, and the owner is told.
--
-- ORDER: apply this BEFORE the application change ships
--
-- One command, hand_over_appointment, does the whole change in one transaction: it locks, checks, reassigns, writes the
-- handover log row, the appointment_audit row and the owner's in-app notification. Any refusal or error writes none of
-- them; if the log or the notification cannot be written, the reassignment rolls back with it.
--   * who: the caller's own ACTIVE owner or practitioner row in the named studio, resolved from auth.uid(), never from a
--     parameter. A non-owner may hand over only an appointment assigned to them; an owner may hand over any.
--   * to whom: an ACTIVE owner or practitioner of the SAME studio, eligible for the service when the service names
--     eligible practitioners (in both capacity modes).
--   * concurrency: the same lock order as move_appointment_core (0220) and the 0297 lock-order fix: the studios row FOR
--     UPDATE, then the studio capacity advisory lock, then the appointment row. The caller states which practitioner it
--     expects to replace (compare-and-set): of two racing handovers the second answers stale_appointment.
--   * availability: the UNCHANGED booked interval is re-validated for the new practitioner with the move command's own
--     validator (validate_appointment_availability, 0152), and the per-resource exclusion constraint stays the final
--     authority (a 23P01 aborts the whole transaction).
--   * retries: the caller sends a request key. A repeat with the same key answers the ORIGINAL handover
--     (already_handed_over) and writes nothing.
--   * authorship: only appointments.practitioner_id changes. Sessions, blocks and notes keep their author.
--   * Unlike move_appointment_core it accepts an appointment whose start has passed: a same-day handover of a visit
--     already under way is the covering case.
--
-- The notification carries staff display names and the appointment time only; no client name or client text.
--
-- Grants (CLAUDE.md §5): the command is SECURITY DEFINER and revoked by name from public, anon, authenticated and
-- service_role, then granted to authenticated only. The log has row-level security with an owner-only SELECT policy;
-- no role holds a write grant on it.
begin;
set local lock_timeout = '5s';

-- Every reference is a composite same-studio FK (the 0094 convention), so a row can never name another studio's
-- appointment or practitioner. The log is history: its appointment and practitioner FKs are NO ACTION, so an
-- appointment or practitioner with handovers cannot be deleted on its own, while deleting the whole studio cascades.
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
  '0560. Append-only log of practitioner handovers. Written only by hand_over_appointment, in the same transaction as the reassignment. Owners read it.';

alter table public.appointment_handovers enable row level security;

drop policy if exists appointment_handovers_owner_select on public.appointment_handovers;
create policy appointment_handovers_owner_select on public.appointment_handovers
  for select to authenticated
  using (public.is_studio_owner(appointment_handovers.studio_id));

revoke all on public.appointment_handovers from public, anon, authenticated, service_role;
grant select on public.appointment_handovers to authenticated;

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

  -- Eligibility, the same rule as validate_appointment_availability (0152) and handoverEligibleTargets: with capacity
  -- on, the target must be listed for the service, so a service that lists nobody makes nobody eligible; with
  -- capacity off, a service that lists practitioners limits the target to them and one that lists nobody does not.
  if v_appt.service_id is not null
     and (v_cap or exists (select 1 from public.service_practitioners sp where sp.service_id = v_appt.service_id))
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

  -- The owner's notification: owner-only event type, one row per handover (deduped on the handover id). Staff
  -- display names with a neutral fallback, never an email, and no client name or other client data: the row links
  -- to the appointment, which the owner can already open.
  select nullif(btrim(pr.display_name), '') into v_prev_name
    from public.practitioners pr where pr.id = v_appt.practitioner_id;

  insert into public.practitioner_notifications (
    studio_id, practitioner_id, event_type, title, body, appointment_id, client_id, href, dedupe_key
  ) values (
    p_studio_id, null, 'appointment_handed_over', 'Appointment handed over',
    format('%s handed over an appointment on %s from %s to %s.',
      coalesce(nullif(btrim(v_actor.display_name), ''), 'A teammate'),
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

revoke all on function public.hand_over_appointment(uuid, uuid, uuid, uuid, uuid) from public;
revoke all on function public.hand_over_appointment(uuid, uuid, uuid, uuid, uuid) from anon;
revoke all on function public.hand_over_appointment(uuid, uuid, uuid, uuid, uuid) from authenticated;
revoke all on function public.hand_over_appointment(uuid, uuid, uuid, uuid, uuid) from service_role;
grant execute on function public.hand_over_appointment(uuid, uuid, uuid, uuid, uuid) to authenticated;

-- The handover notification is owner-only in the database, not only in the bell's query: a same-studio member who is
-- not an owner can neither read nor mark read an appointment_handed_over row. Every other event type keeps 0070's
-- member access unchanged.
drop policy if exists practitioner_notifications_member_read on public.practitioner_notifications;
create policy practitioner_notifications_member_read
  on public.practitioner_notifications
  for select
  to authenticated
  using (
    public.is_studio_member(studio_id)
    and (event_type <> 'appointment_handed_over' or public.is_studio_owner(studio_id))
  );

drop policy if exists practitioner_notifications_member_update on public.practitioner_notifications;
create policy practitioner_notifications_member_update
  on public.practitioner_notifications
  for update
  to authenticated
  using (
    public.is_studio_member(studio_id)
    and (event_type <> 'appointment_handed_over' or public.is_studio_owner(studio_id))
  )
  with check (
    public.is_studio_member(studio_id)
    and (event_type <> 'appointment_handed_over' or public.is_studio_owner(studio_id))
  );

commit;
