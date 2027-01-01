-- ORDER: apply this BEFORE the application change ships
-- 0745. HON-302: edit an existing appointment in place instead of cancelling and rebooking.
--
-- THE GAP. A studio that wants to turn a 15-minute visit into a 30-minute one cancels and rebooks, and the client gets a
-- cancellation email and a new booking email. No command changes an appointment's service or duration: move_appointment_core
-- keeps service_id and recomputes ends_at from the stored duration_minutes, and set_appointment_notes writes only notes.
--
-- THE FIX. One service-role command, edit_appointment, changes service, duration, practitioner, start time and notes in one
-- transaction on the same row, so intake, consent, payment, chart and notification history stay attached.
--   * Locks: the studio row and the studio capacity lock, then the appointment row, in move_appointment_core's order.
--   * Concurrency: the caller states the start, end, service, practitioner and md5(notes) it saw. Any difference is
--     'stale_appointment'. updated_at is not used: appointments_set_updated_at_trg stamps it on every write, the reminder
--     workers included, so it would report conflicts nobody made.
--   * Roles follow create_appointment_core and move_appointment_core: a practitioner edits only their own appointment, cannot
--     reassign, cannot set a duration other than the service default and cannot book outside availability. The owner can.
--     A duration other than the service default is 15 to 360 minutes in steps of 15.
--   * Protection: only a confirmed appointment that has not started. A service or duration change is also refused when the
--     visit has a chart, a bill, a payment, a paid or waived settlement, a fee or postcare, because the quoted price is read from
--     the current service. appointment_has_blocking_dependents and appointment_has_blocking_settlement answer most of it. Neither
--     sees a cancellation or no-show fee in payment_charge_attempts, so that table is read here, and as in the public reschedule
--     (0171) an attempt counts unless it was cancelled or failed.
--   * Scheduling: capacity eligibility and working hours through validate_appointment_availability, excluding this row. The
--     0029 exclusion (23P01) and the buffer trigger (HB001) still decide overlap; another appointment is never moved.
--   * Reminders: a new start time leaves the reminder columns as they are, exactly as move_appointment_core does.
--   * Calendar: a service change at the same time bumps sync_version, so the synced event is sent again. It holds only a fixed title
--     and the times, so nothing in it changes.
--   * Audit: one appointment_audit row, action 'edited', with the previous and new values. Notes are recorded as lengths.
--   * studios.appointment_edit_notice_enabled (default false): whether a service or duration change emails the client. It is
--     off for every studio until the owner of Hone turns it on: as for onboarding_v2_enabled (0140), a trigger refuses a change by
--     a signed-in user, the studio owner included. Time and practitioner changes keep the existing move email.
--
-- The old application never calls edit_appointment, so the function is inert until the new one ships.
-- ROLLBACK: supabase/rollbacks/0745_edit_appointment.down.sql.

begin;
set local lock_timeout = '5s';

alter table public.studios
  add column if not exists appointment_edit_notice_enabled boolean not null default false;
comment on column public.studios.appointment_edit_notice_enabled is
  '0745 HON-302: email the client when staff change an appointment''s service or duration. Off by default.';

create or replace function public.guard_appointment_edit_notice_activation()
returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  if new.appointment_edit_notice_enabled is distinct from old.appointment_edit_notice_enabled
     and current_user in ('anon', 'authenticated') then
    raise exception
      'appointment_edit_notice_enabled is operator-controlled; role % may not change it',
      current_user
      using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function public.guard_appointment_edit_notice_activation() from public, anon, authenticated, service_role;

create or replace trigger studios_guard_edit_notice_flag_trg
  before update of appointment_edit_notice_enabled on public.studios
  for each row
  execute function public.guard_appointment_edit_notice_activation();

create or replace function public.edit_appointment(
  p_appointment_id             uuid,
  p_studio_id                  uuid,
  p_actor_practitioner_id      uuid,
  p_expected_starts_at         timestamptz,
  p_expected_ends_at           timestamptz,
  p_expected_service_id        uuid,
  p_expected_practitioner_id   uuid,
  p_expected_notes_md5         text,
  p_new_starts_at              timestamptz,
  p_new_service_id             uuid,
  p_new_duration_minutes       integer,
  p_new_practitioner_id        uuid,
  p_set_notes                  boolean,
  p_new_notes                  text,
  p_allow_outside_availability boolean default false
)
returns table(
  result                   text,
  appointment_id           uuid,
  previous_starts_at       timestamptz,
  previous_ends_at         timestamptz,
  new_starts_at            timestamptz,
  new_ends_at              timestamptz,
  previous_practitioner_id uuid,
  new_practitioner_id      uuid,
  changed                  text[]
)
language plpgsql
security definer
set search_path to 'pg_catalog', 'pg_temp'
as $function$
declare
  c_max_notes   constant integer := 2000;
  v_cap         boolean;
  v_book        boolean;
  v_role        text;
  v_appt        public.appointments%rowtype;
  v_target      uuid;
  v_service     uuid;
  v_default     integer;
  v_duration    integer;
  v_notes       text;
  v_new_ends    timestamptz;
  v_time        boolean;
  v_dur         boolean;
  v_svc         boolean;
  v_reassign    boolean;
  v_notes_chg   boolean;
  v_schedule    boolean;
  v_override    boolean;
  v_block       text;
  v_avail       text;
  v_changed     text[] := '{}';
  v_now         timestamptz := now();
begin
  select coalesce(s.practitioner_capacity_enabled, false),
         coalesce(s.practitioner_capacity_booking_enabled, false)
    into v_cap, v_book
    from public.studios s
   where s.id = p_studio_id
   for update;
  if not found then
    return query select 'studio_not_found'::text, null::uuid, null::timestamptz, null::timestamptz,
      null::timestamptz, null::timestamptz, null::uuid, null::uuid, null::text[];
    return;
  end if;
  perform public.acquire_studio_capacity_lock(p_studio_id);

  select * into v_appt
    from public.appointments a
   where a.id = p_appointment_id and a.studio_id = p_studio_id
   for update;
  if not found then
    return query select 'appointment_not_found'::text, null::uuid, null::timestamptz, null::timestamptz,
      null::timestamptz, null::timestamptz, null::uuid, null::uuid, null::text[];
    return;
  end if;

  select pr.role into v_role
    from public.practitioners pr
   where pr.id = p_actor_practitioner_id and pr.studio_id = p_studio_id and pr.active = true;
  if v_role is null
     or (v_role <> 'owner' and v_appt.practitioner_id is distinct from p_actor_practitioner_id) then
    return query select 'not_authorized'::text, v_appt.id, v_appt.starts_at, v_appt.ends_at,
      null::timestamptz, null::timestamptz, v_appt.practitioner_id, null::uuid, null::text[];
    return;
  end if;

  if v_appt.status <> 'confirmed' or v_appt.starts_at <= v_now then
    return query select 'appointment_not_editable'::text, v_appt.id, v_appt.starts_at, v_appt.ends_at,
      null::timestamptz, null::timestamptz, v_appt.practitioner_id, null::uuid, null::text[];
    return;
  end if;

  if v_appt.starts_at is distinct from p_expected_starts_at
     or v_appt.ends_at is distinct from p_expected_ends_at
     or v_appt.service_id is distinct from p_expected_service_id
     or v_appt.practitioner_id is distinct from p_expected_practitioner_id
     or md5(coalesce(v_appt.notes, '')) is distinct from p_expected_notes_md5 then
    return query select 'stale_appointment'::text, v_appt.id, v_appt.starts_at, v_appt.ends_at,
      null::timestamptz, null::timestamptz, v_appt.practitioner_id, null::uuid, null::text[];
    return;
  end if;

  v_target   := coalesce(p_new_practitioner_id, v_appt.practitioner_id);
  v_service  := p_new_service_id;
  v_duration := coalesce(p_new_duration_minutes, v_appt.duration_minutes);

  v_time     := p_new_starts_at is distinct from v_appt.starts_at;
  v_svc      := v_service is distinct from v_appt.service_id;
  v_dur      := v_duration is distinct from v_appt.duration_minutes;
  v_reassign := v_target is distinct from v_appt.practitioner_id;

  v_notes := v_appt.notes;
  if coalesce(p_set_notes, false) then
    v_notes := btrim(coalesce(p_new_notes, ''));
    if length(v_notes) > c_max_notes then
      return query select 'notes_too_long'::text, v_appt.id, v_appt.starts_at, v_appt.ends_at,
        null::timestamptz, null::timestamptz, v_appt.practitioner_id, null::uuid, null::text[];
      return;
    end if;
    if v_notes = '' then
      v_notes := null;
    end if;
  end if;
  v_notes_chg := v_notes is distinct from v_appt.notes;
  v_schedule  := v_time or v_svc or v_dur or v_reassign;

  if not v_schedule and not v_notes_chg then
    return query select 'no_change'::text, v_appt.id, v_appt.starts_at, v_appt.ends_at,
      v_appt.starts_at, v_appt.ends_at, v_appt.practitioner_id, v_appt.practitioner_id, '{}'::text[];
    return;
  end if;

  if v_time and (p_new_starts_at is null or p_new_starts_at <= v_now) then
    return query select 'invalid_time'::text, v_appt.id, v_appt.starts_at, v_appt.ends_at,
      null::timestamptz, null::timestamptz, v_appt.practitioner_id, null::uuid, null::text[];
    return;
  end if;

  if (v_reassign or coalesce(p_allow_outside_availability, false)) and v_role <> 'owner' then
    return query select 'not_authorized'::text, v_appt.id, v_appt.starts_at, v_appt.ends_at,
      null::timestamptz, null::timestamptz, v_appt.practitioner_id, null::uuid, null::text[];
    return;
  end if;

  if v_svc or v_dur then
    if v_service is null then
      return query select 'invalid_service'::text, v_appt.id, v_appt.starts_at, v_appt.ends_at,
        null::timestamptz, null::timestamptz, v_appt.practitioner_id, null::uuid, null::text[];
      return;
    end if;
    select sv.default_duration_minutes into v_default
      from public.services sv
     where sv.id = v_service and sv.studio_id = p_studio_id
       -- Constraint: a staff-only service (0728) is inactive for clients but staff can book it; the column may not exist yet.
       and (sv.active = true or not v_svc or coalesce(to_jsonb(sv)->>'staff_booking' = 'enabled', false));
    if not found then
      return query select 'invalid_service'::text, v_appt.id, v_appt.starts_at, v_appt.ends_at,
        null::timestamptz, null::timestamptz, v_appt.practitioner_id, null::uuid, null::text[];
      return;
    end if;
    v_override := v_duration is distinct from v_default;
    if v_override then
      if v_duration < 15 or v_duration > 360 or (v_duration % 15) <> 0 then
        return query select 'invalid_duration'::text, v_appt.id, v_appt.starts_at, v_appt.ends_at,
          null::timestamptz, null::timestamptz, v_appt.practitioner_id, null::uuid, null::text[];
        return;
      end if;
      if v_role <> 'owner' then
        return query select 'not_authorized'::text, v_appt.id, v_appt.starts_at, v_appt.ends_at,
          null::timestamptz, null::timestamptz, v_appt.practitioner_id, null::uuid, null::text[];
        return;
      end if;
    end if;

    v_block := public.appointment_has_blocking_dependents(v_appt.id, p_studio_id);
    if v_block is null and public.appointment_has_blocking_settlement(p_studio_id, v_appt.id) then
      v_block := 'settled';
    end if;
    if v_block is null then
      select case when c.charge_reason = 'session_payment' then 'payment_state' else 'manual_fee' end into v_block
        from public.payment_charge_attempts c
        left join public.sessions s on s.id = c.session_id and s.studio_id = c.studio_id
       where c.studio_id = p_studio_id
         and coalesce(c.appointment_id, s.appointment_id) = v_appt.id
         and c.status not in ('cancelled', 'failed')
       limit 1;
    end if;
    if v_block is not null then
      return query select ('protected_' || v_block)::text, v_appt.id, v_appt.starts_at, v_appt.ends_at,
        null::timestamptz, null::timestamptz, v_appt.practitioner_id, null::uuid, null::text[];
      return;
    end if;
  end if;

  if v_reassign and not exists (
    select 1 from public.practitioners pr
     where pr.id = v_target and pr.studio_id = p_studio_id and pr.active = true
  ) then
    return query select 'invalid_practitioner'::text, v_appt.id, v_appt.starts_at, v_appt.ends_at,
      null::timestamptz, null::timestamptz, v_appt.practitioner_id, null::uuid, null::text[];
    return;
  end if;

  v_new_ends := p_new_starts_at + make_interval(mins => v_duration);

  if v_schedule then
    if v_cap and not v_book then
      return query select 'booking_paused'::text, v_appt.id, v_appt.starts_at, v_appt.ends_at,
        null::timestamptz, null::timestamptz, v_appt.practitioner_id, null::uuid, null::text[];
      return;
    end if;
    v_avail := public.validate_appointment_availability(
      p_studio_id, v_target, v_service, p_new_starts_at, v_new_ends, v_appt.id,
      coalesce(p_allow_outside_availability, false)
    );
    if v_avail <> 'ok' then
      return query select v_avail, v_appt.id, v_appt.starts_at, v_appt.ends_at,
        null::timestamptz, null::timestamptz, v_appt.practitioner_id, null::uuid, null::text[];
      return;
    end if;
  end if;

  if v_time     then v_changed := v_changed || 'time'::text; end if;
  if v_dur      then v_changed := v_changed || 'duration'::text; end if;
  if v_svc      then v_changed := v_changed || 'service'::text; end if;
  if v_reassign then v_changed := v_changed || 'practitioner'::text; end if;
  if v_notes_chg then v_changed := v_changed || 'notes'::text; end if;

  if v_schedule then
    update public.appointments a
       set starts_at        = p_new_starts_at,
           ends_at          = v_new_ends,
           duration_minutes = v_duration,
           service_id       = v_service,
           practitioner_id  = v_target,
           notes            = v_notes,
           sync_version     = case when v_svc and not v_time and not v_dur
                                   then a.sync_version + 1 else a.sync_version end,
           booked_outside_availability = coalesce(p_allow_outside_availability, false),
           outside_availability_authorized_by_practitioner_id =
             case when p_allow_outside_availability then p_actor_practitioner_id end,
           outside_availability_authorized_role =
             case when p_allow_outside_availability then v_role end,
           outside_availability_authorized_at =
             case when p_allow_outside_availability then v_now end,
           updated_at       = v_now
     where a.id = v_appt.id and a.studio_id = p_studio_id;
  else
    update public.appointments a
       set notes      = v_notes,
           updated_at = v_now
     where a.id = v_appt.id and a.studio_id = p_studio_id;
  end if;

  perform public.write_appointment_audit(
    v_appt.id,
    'practitioner',
    p_actor_practitioner_id,
    'edited',
    jsonb_build_object(
      'source',                   'internal_edit_command',
      'changed',                  to_jsonb(v_changed),
      'previous_starts_at',       v_appt.starts_at,
      'previous_ends_at',         v_appt.ends_at,
      'new_starts_at',            p_new_starts_at,
      'new_ends_at',              v_new_ends,
      'previous_duration_minutes', v_appt.duration_minutes,
      'new_duration_minutes',     v_duration,
      'previous_service_id',      v_appt.service_id,
      'new_service_id',           v_service,
      'previous_practitioner_id', v_appt.practitioner_id,
      'new_practitioner_id',      v_target,
      'previous_notes_length',    coalesce(length(v_appt.notes), 0),
      'new_notes_length',         coalesce(length(v_notes), 0),
      'outside_availability',     coalesce(p_allow_outside_availability, false)
    )
  );

  return query select 'edited'::text, v_appt.id, v_appt.starts_at, v_appt.ends_at, p_new_starts_at, v_new_ends,
    v_appt.practitioner_id, v_target, v_changed;
end;
$function$;

revoke execute on function public.edit_appointment(uuid, uuid, uuid, timestamptz, timestamptz, uuid, uuid, text, timestamptz, uuid, integer, uuid, boolean, text, boolean) from public;
revoke execute on function public.edit_appointment(uuid, uuid, uuid, timestamptz, timestamptz, uuid, uuid, text, timestamptz, uuid, integer, uuid, boolean, text, boolean) from anon;
revoke execute on function public.edit_appointment(uuid, uuid, uuid, timestamptz, timestamptz, uuid, uuid, text, timestamptz, uuid, integer, uuid, boolean, text, boolean) from authenticated;
grant execute on function public.edit_appointment(uuid, uuid, uuid, timestamptz, timestamptz, uuid, uuid, text, timestamptz, uuid, integer, uuid, boolean, text, boolean) to service_role;

comment on function public.edit_appointment(uuid, uuid, uuid, timestamptz, timestamptz, uuid, uuid, text, timestamptz, uuid, integer, uuid, boolean, text, boolean) is
  '0745 HON-302. Service role: edit service, duration, practitioner, start and notes of a confirmed future appointment in place, with an expected-values concurrency check, the move/create role rules, availability validation and one edited audit row.';

do $$
begin
  if has_function_privilege('anon', 'public.edit_appointment(uuid,uuid,uuid,timestamptz,timestamptz,uuid,uuid,text,timestamptz,uuid,integer,uuid,boolean,text,boolean)', 'execute')
     or has_function_privilege('authenticated', 'public.edit_appointment(uuid,uuid,uuid,timestamptz,timestamptz,uuid,uuid,text,timestamptz,uuid,integer,uuid,boolean,text,boolean)', 'execute')
     or not has_function_privilege('service_role', 'public.edit_appointment(uuid,uuid,uuid,timestamptz,timestamptz,uuid,uuid,text,timestamptz,uuid,integer,uuid,boolean,text,boolean)', 'execute') then
    raise exception '0745: edit_appointment ACL is not service-role only' using errcode = '55000';
  end if;
end;
$$;

commit;
