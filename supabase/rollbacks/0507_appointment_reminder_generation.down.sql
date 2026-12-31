-- Pause and drain timed reminders. Roll back the application first. Keep 0507 in place once there is history.
-- Empty synthetic reversals only. Neither an unacknowledged hold nor a delivery can be discarded.
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regclass('public.appointment_reminder_deliveries') is null then
    raise exception '0507 rollback: 0507 is not applied; refusing' using errcode = '55000';
  end if;
  lock table public.appointments, public.appointment_reminder_deliveries in access exclusive mode;
  if exists (select 1 from public.appointment_reminder_deliveries)
     or exists (select 1 from public.appointments where reminder_generation<>0) then
    raise exception '0507 rollback refused: preserve timed reminder history' using errcode = '55000';
  end if;
  if (select md5(p.prosrc) from pg_proc p
       where p.oid = 'public.move_appointment_core(text,uuid,uuid,uuid,uuid,timestamptz,timestamptz,timestamptz,boolean)'::regprocedure)
     <> '45fcbe8c23572ee1bcaac59bef027ed4' then
    raise exception '0507 rollback: the live move_appointment_core is not the 0507 body; refusing' using errcode = 'check_violation';
  end if;
end;
$$;

CREATE OR REPLACE FUNCTION public.move_appointment_core(p_actor_kind text, p_appointment_id uuid, p_studio_id uuid, p_actor_id uuid, p_target_practitioner_id uuid, p_expected_starts_at timestamp with time zone, p_expected_ends_at timestamp with time zone, p_new_starts_at timestamp with time zone, p_allow_outside_availability boolean)
 RETURNS TABLE(result text, appointment_id uuid, previous_starts_at timestamp with time zone, previous_ends_at timestamp with time zone, new_starts_at timestamp with time zone, new_ends_at timestamp with time zone, previous_practitioner_id uuid, new_practitioner_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
declare
  v_cap        boolean;
  v_book       boolean;
  v_actor_role text;
  v_appt       public.appointments%rowtype;
  v_target     uuid;
  v_new_ends   timestamptz;
  v_reassign   boolean;
  v_time_move  boolean;
  v_avail      text;
  v_now        timestamptz := now();
begin
  select coalesce(s.practitioner_capacity_enabled, false),
         coalesce(s.practitioner_capacity_booking_enabled, false)
    into v_cap, v_book
    from public.studios s
   where s.id = p_studio_id
   for update;
  if not found then
    return query select 'studio_not_found'::text, null::uuid, null::timestamptz, null::timestamptz,
      null::timestamptz, null::timestamptz, null::uuid, null::uuid;
    return;
  end if;
  perform public.acquire_studio_capacity_lock(p_studio_id);

  select * into v_appt
    from public.appointments a
   where a.id = p_appointment_id and a.studio_id = p_studio_id
   for update;
  if not found then
    return query select 'appointment_not_found'::text, null::uuid, null::timestamptz, null::timestamptz,
      null::timestamptz, null::timestamptz, null::uuid, null::uuid;
    return;
  end if;

  v_target := coalesce(p_target_practitioner_id, v_appt.practitioner_id);

  if v_appt.status <> 'confirmed' or v_appt.starts_at <= v_now then
    return query select 'appointment_not_movable'::text, v_appt.id, v_appt.starts_at, v_appt.ends_at,
      null::timestamptz, null::timestamptz, v_appt.practitioner_id, null::uuid;
    return;
  end if;

  if v_appt.starts_at is distinct from p_expected_starts_at
     or v_appt.ends_at is distinct from p_expected_ends_at then
    return query select 'stale_appointment'::text, v_appt.id, v_appt.starts_at, v_appt.ends_at,
      null::timestamptz, null::timestamptz, v_appt.practitioner_id, null::uuid;
    return;
  end if;

  if p_new_starts_at is null or p_new_starts_at <= v_now then
    return query select 'invalid_time'::text, v_appt.id, v_appt.starts_at, v_appt.ends_at,
      null::timestamptz, null::timestamptz, v_appt.practitioner_id, null::uuid;
    return;
  end if;

  v_reassign  := v_target is distinct from v_appt.practitioner_id;
  v_time_move := p_new_starts_at is distinct from v_appt.starts_at;

  if p_actor_kind = 'practitioner' then
    select pr.role into v_actor_role
      from public.practitioners pr
     where pr.id = p_actor_id and pr.studio_id = p_studio_id and pr.active = true;
    if v_actor_role is null then
      return query select 'not_authorized'::text, v_appt.id, v_appt.starts_at, v_appt.ends_at,
        null::timestamptz, null::timestamptz, v_appt.practitioner_id, null::uuid;
      return;
    end if;
    if v_actor_role <> 'owner'
       and (v_appt.practitioner_id is distinct from p_actor_id or v_reassign) then
      return query select 'not_authorized'::text, v_appt.id, v_appt.starts_at, v_appt.ends_at,
        null::timestamptz, null::timestamptz, v_appt.practitioner_id, null::uuid;
      return;
    end if;
    if p_allow_outside_availability and v_actor_role <> 'owner' then
      return query select 'not_authorized'::text, v_appt.id, v_appt.starts_at, v_appt.ends_at,
        null::timestamptz, null::timestamptz, v_appt.practitioner_id, null::uuid;
      return;
    end if;
  elsif p_actor_kind = 'receptionist' then
    perform 1
      from public.studio_receptionists sr
     where sr.id = p_actor_id and sr.studio_id = p_studio_id and sr.active
     for share;
    if not found or p_allow_outside_availability then
      return query select 'not_authorized'::text, v_appt.id, v_appt.starts_at, v_appt.ends_at,
        null::timestamptz, null::timestamptz, v_appt.practitioner_id, null::uuid;
      return;
    end if;
    -- The treating practitioner after this move, whether reassigned or kept,
    -- must be an ACTIVE owner or practitioner of this studio, with or without
    -- capacity mode (Codex P2 4244379181 on #862): a time-only move must not
    -- leave a booking on a deactivated practitioner either. The sentinels are
    -- the capacity branch's own.
    if not exists (
      select 1 from public.practitioners pr
       where pr.id = v_target and pr.studio_id = p_studio_id and pr.active = true
    ) then
      return query select
        case when v_reassign then 'invalid_practitioner' else 'practitioner_reassignment_required' end,
        v_appt.id, v_appt.starts_at, v_appt.ends_at,
        null::timestamptz, null::timestamptz, v_appt.practitioner_id, null::uuid;
      return;
    end if;
    v_actor_role := 'receptionist';
  else
    return query select 'not_authorized'::text, v_appt.id, v_appt.starts_at, v_appt.ends_at,
      null::timestamptz, null::timestamptz, v_appt.practitioner_id, null::uuid;
    return;
  end if;

  if v_cap then
    if not exists (
      select 1 from public.practitioners pr
       where pr.id = v_target and pr.studio_id = p_studio_id and pr.active = true
    ) then
      return query select
        case when v_reassign then 'invalid_practitioner' else 'practitioner_reassignment_required' end,
        v_appt.id, v_appt.starts_at, v_appt.ends_at,
        null::timestamptz, null::timestamptz, v_appt.practitioner_id, null::uuid;
      return;
    end if;
    if v_appt.service_id is not null and not exists (
      select 1 from public.service_practitioners sp
       where sp.service_id = v_appt.service_id and sp.practitioner_id = v_target
    ) then
      return query select
        case when v_reassign then 'not_eligible' else 'practitioner_reassignment_required' end,
        v_appt.id, v_appt.starts_at, v_appt.ends_at,
        null::timestamptz, null::timestamptz, v_appt.practitioner_id, null::uuid;
      return;
    end if;
  end if;

  if not v_time_move and not v_reassign then
    return query select 'no_change'::text, v_appt.id, v_appt.starts_at, v_appt.ends_at,
      v_appt.starts_at, v_appt.ends_at, v_appt.practitioner_id, v_appt.practitioner_id;
    return;
  end if;

  if v_cap and not v_book then
    return query select 'booking_paused'::text, v_appt.id, v_appt.starts_at, v_appt.ends_at,
      null::timestamptz, null::timestamptz, v_appt.practitioner_id, null::uuid;
    return;
  end if;

  v_new_ends := p_new_starts_at + make_interval(mins => v_appt.duration_minutes);

  v_avail := public.validate_appointment_availability(
    p_studio_id, v_target, v_appt.service_id,
    p_new_starts_at, v_new_ends, v_appt.id, p_allow_outside_availability
  );
  if v_avail <> 'ok' then
    return query select v_avail, v_appt.id, v_appt.starts_at, v_appt.ends_at,
      null::timestamptz, null::timestamptz, v_appt.practitioner_id, null::uuid;
    return;
  end if;

  update public.appointments
     set starts_at                   = p_new_starts_at,
         ends_at                     = v_new_ends,
         practitioner_id             = v_target,
         booked_outside_availability = p_allow_outside_availability,
         -- 0174: re-attribute the override to THIS move's authoriser, or clear
         -- it. A receptionist can never set the flag (gate above), so a
         -- receptionist move always clears a stale override.
         outside_availability_authorized_by_practitioner_id =
           case when p_allow_outside_availability then p_actor_id end,
         outside_availability_authorized_role =
           case when p_allow_outside_availability then v_actor_role end,
         outside_availability_authorized_at =
           case when p_allow_outside_availability then v_now end,
         updated_at                  = v_now
   where id = v_appt.id and studio_id = p_studio_id;

  insert into public.appointment_audit (appointment_id, actor_type, actor_id, action, details)
  values (
    v_appt.id, p_actor_kind, p_actor_id,
    case when v_reassign and v_time_move then 'moved_and_reassigned'
         when v_reassign then 'reassigned'
         else 'moved' end,
    jsonb_build_object(
      'source', case when p_actor_kind = 'receptionist'
                     then 'receptionist_move_command'
                     else 'internal_move_reassign_command' end,
      'previous_starts_at', v_appt.starts_at,
      'previous_ends_at', v_appt.ends_at,
      'new_starts_at', p_new_starts_at,
      'new_ends_at', v_new_ends,
      'previous_practitioner_id', v_appt.practitioner_id,
      'new_practitioner_id', v_target,
      'outside_availability', p_allow_outside_availability
    )
  );

  return query select
    case when v_reassign and v_time_move then 'moved_and_reassigned'
         when v_reassign then 'reassigned'
         else 'moved' end,
    v_appt.id, v_appt.starts_at, v_appt.ends_at, p_new_starts_at, v_new_ends,
    v_appt.practitioner_id, v_target;
  return;
end;
$function$;


do $$
begin
  if (select md5(p.prosrc) from pg_proc p
       where p.oid = 'public.move_appointment_core(text,uuid,uuid,uuid,uuid,timestamptz,timestamptz,timestamptz,boolean)'::regprocedure)
     <> 'd1deef17cf5cbe9f69f4e5e20f62c16e' then
    raise exception '0507 rollback: restored move_appointment_core does not match the pre-0507 body' using errcode = 'check_violation';
  end if;
end;
$$;

drop trigger guard_email_reminder_24h on public.appointments;
drop trigger guard_email_reminder_2h on public.appointments;
drop trigger guard_sms_reminder_24h on public.appointments;
drop trigger guard_sms_reminder_2h on public.appointments;
drop function public.guard_timed_reminder_claim();
drop function public.begin_appointment_reminder_handoff(uuid, text, text, bigint, timestamptz, timestamptz, uuid, uuid, text, text, boolean);
drop function public.record_appointment_reminder_v2(uuid, text, text, bigint, timestamptz, timestamptz, boolean, boolean, boolean);
drop function public.appointment_reminder_claim_is_current(uuid, text, text, bigint, timestamptz, timestamptz);
drop function public.claim_appointment_reminder_v2(uuid, text, text, timestamptz, timestamptz);
drop function public.rearm_appointment_reminders(uuid);
drop table public.appointment_reminder_deliveries;
alter table public.appointments drop column reminder_generation;

commit;
