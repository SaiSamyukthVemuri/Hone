-- 0492. SMS-03: a rescheduled appointment earns reminders for its new time.
--
-- THE GAP. Reminder slots live on the appointment row (reminder_{24h,2h}_* for email, sms_reminder_{24h,2h}_* for SMS). A slot
-- that went out, or used its three attempts, stays spent after move_appointment_core changes starts_at, so the client is never
-- reminded about the new time. record_email_result and record_sms_result also stamp blind: a send claimed for the old time that
-- settles after a move marks the new time as reminded. tests/db/qa-p14-reminders-after-change.db.test.ts and
-- tests/db/sms-03-reminder-generation.db.test.ts reproduce both on 0477 and below.
--
-- THE FIX (no trigger; the trigger design was rejected).
--   * appointments.reminder_generation counts start-time changes. Only move_appointment_core changes starts_at (public reschedule
--     inserts a new row), so it is the one place that bumps it, and only when the start time itself changes. A reassignment at
--     the same time, or any other edit, leaves the generation and the slots alone.
--   * appointment_reminder_deliveries keeps every delivered reminder, keyed by (appointment, channel, kind, start time). It is
--     the delivery history the slots no longer hold after a move, and it is what stops a second reminder for a start time and
--     interval that already had one (a move away and back again).
--   * rearm_appointment_reminders runs inside move_appointment_core after the update, under the same row lock. It bumps the
--     generation, refills each sent_at from the history for the new start (null when none), gives each slot a fresh attempt
--     budget, and keeps any claim in flight so a second worker cannot claim the slot until the first one settles.
--   * claim_appointment_reminder_v2 claims under the row lock, refuses when the history already holds a delivery for this start,
--     and returns the generation and the claim token. appointment_reminder_claim_is_current lets a worker check, right before
--     the provider call, that its claim still serves the current start. record_appointment_reminder_v2 writes the history for
--     the start the send served, stamps the slot only when the generation still matches, and releases only its own claim.
--   * Overdue reminders are not created: a move only resets slots, and the existing send windows (lib/cron/reminder-schedule.ts,
--     lib/sms/reminder-quiet-hours.ts) still decide whether the new time is due. Consent, cancellation, archived clients and
--     quiet hours are still checked by the same code paths as before.
--   * Legacy claims and records are retained for confirmations, intake reminders, and rollback.
--
-- ORDER: apply this BEFORE the application change ships
-- Pause and drain appointment reminder workers through the new application deploy.
-- The old reminder RPCs have no start time or claim token in their result call and cannot account for this generation safely.
-- Out of scope here: the intake reminders (7d, 3d) keep their slots across a move, as before.

begin;
set local lock_timeout = '5s';

do $$
begin
  if (select md5(p.prosrc) from pg_proc p
       where p.oid = to_regprocedure('public.move_appointment_core(text,uuid,uuid,uuid,uuid,timestamptz,timestamptz,timestamptz,boolean)'))
     is distinct from 'd1deef17cf5cbe9f69f4e5e20f62c16e' then
    raise exception '0492: the live move_appointment_core does not match the reviewed 0220 body' using errcode = 'check_violation';
  end if;
end;
$$;

alter table public.appointments
  add column if not exists reminder_generation bigint not null default 0;

create table public.appointment_reminder_deliveries (
  id             uuid primary key default gen_random_uuid(),
  appointment_id uuid not null references public.appointments(id) on delete cascade,
  studio_id      uuid not null,
  channel        text not null check (channel in ('email', 'sms')),
  kind           text not null check (kind in ('reminder_24h', 'reminder_2h')),
  starts_at      timestamptz not null,
  generation     bigint not null,
  delivered_at   timestamptz not null default now(),
  constraint appointment_reminder_deliveries_once unique (appointment_id, channel, kind, starts_at)
);
alter table public.appointment_reminder_deliveries enable row level security;
revoke all on table public.appointment_reminder_deliveries from public, anon, authenticated, service_role;
comment on table public.appointment_reminder_deliveries is
  '0492 SMS-03: one row per appointment reminder delivered (or possibly delivered), per channel, interval and start time.';

insert into public.appointment_reminder_deliveries (appointment_id, studio_id, channel, kind, starts_at, generation, delivered_at)
select a.id, a.studio_id, v.channel, v.kind, a.starts_at, 0, v.sent_at
  from public.appointments a
  cross join lateral (values
    ('email', 'reminder_24h', a.reminder_24h_sent_at),
    ('email', 'reminder_2h',  a.reminder_2h_sent_at),
    ('sms',   'reminder_24h', a.sms_reminder_24h_sent_at),
    ('sms',   'reminder_2h',  a.sms_reminder_2h_sent_at)
  ) as v(channel, kind, sent_at)
 where v.sent_at is not null
on conflict (appointment_id, channel, kind, starts_at) do nothing;

create or replace function public.rearm_appointment_reminders(p_appointment_id uuid)
returns void
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  update public.appointments a
     set reminder_generation        = a.reminder_generation + 1,
         reminder_24h_sent_at       = (select max(d.delivered_at) from public.appointment_reminder_deliveries d
                                        where d.appointment_id = a.id and d.channel = 'email' and d.kind = 'reminder_24h' and d.starts_at = a.starts_at),
         reminder_2h_sent_at        = (select max(d.delivered_at) from public.appointment_reminder_deliveries d
                                        where d.appointment_id = a.id and d.channel = 'email' and d.kind = 'reminder_2h' and d.starts_at = a.starts_at),
         sms_reminder_24h_sent_at   = (select max(d.delivered_at) from public.appointment_reminder_deliveries d
                                        where d.appointment_id = a.id and d.channel = 'sms' and d.kind = 'reminder_24h' and d.starts_at = a.starts_at),
         sms_reminder_2h_sent_at    = (select max(d.delivered_at) from public.appointment_reminder_deliveries d
                                        where d.appointment_id = a.id and d.channel = 'sms' and d.kind = 'reminder_2h' and d.starts_at = a.starts_at),
         reminder_24h_send_attempts     = 0,
         reminder_2h_send_attempts      = 0,
         sms_reminder_24h_send_attempts = 0,
         sms_reminder_2h_send_attempts  = 0
   where a.id = p_appointment_id;
end;
$$;
revoke all on function public.rearm_appointment_reminders(uuid) from public, anon, authenticated, service_role;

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

  -- 0492 (SMS-03): a new start time earns its own reminders. Reassigning at the same time keeps them.
  if v_time_move then
    perform public.rearm_appointment_reminders(v_appt.id);
  end if;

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

create or replace function public.claim_appointment_reminder_v2(
  p_appointment_id uuid,
  p_channel        text,
  p_kind           text,
  p_window_start   timestamptz,
  p_window_end     timestamptz
) returns table (result text, starts_at timestamptz, generation bigint, claim_token timestamptz)
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_status    text;
  v_starts    timestamptz;
  v_gen       bigint;
  v_slot      text;
  v_delivered timestamptz;
  v_claimed   boolean;
  v_token     timestamptz;
begin
  if p_appointment_id is null or p_window_start is null or p_window_end is null
     or p_channel is null or p_channel not in ('email', 'sms')
     or p_kind is null or p_kind not in ('reminder_24h', 'reminder_2h') then
    return query select 'invalid_input'::text, null::timestamptz, null::bigint, null::timestamptz;
    return;
  end if;
  v_slot := case when p_channel = 'sms' then 'sms_' else '' end || p_kind;

  select a.status, a.starts_at, a.reminder_generation
    into v_status, v_starts, v_gen
    from public.appointments a
   where a.id = p_appointment_id
     for no key update;
  if not found then
    return query select 'not_found'::text, null::timestamptz, null::bigint, null::timestamptz;
    return;
  end if;
  if v_status is distinct from 'confirmed' then
    return query select 'not_confirmed'::text, v_starts, v_gen, null::timestamptz;
    return;
  end if;
  if v_starts < p_window_start or v_starts > p_window_end then
    return query select 'outside_window'::text, v_starts, v_gen, null::timestamptz;
    return;
  end if;

  -- Constraint: a stamped slot answers not_claimed, exactly as the claims before 0492 did.
  execute format('select %I from public.appointments where id = $1', v_slot || '_sent_at')
    into v_delivered using p_appointment_id;
  if v_delivered is not null then
    return query select 'not_claimed'::text, v_starts, v_gen, null::timestamptz;
    return;
  end if;

  -- Constraint: an empty slot whose start time the history already reminded is restamped and refused (already_delivered).
  select max(d.delivered_at) into v_delivered
    from public.appointment_reminder_deliveries d
   where d.appointment_id = p_appointment_id and d.channel = p_channel and d.kind = p_kind and d.starts_at = v_starts;
  if v_delivered is not null then
    execute format('update public.appointments set %1$I = coalesce(%1$I, $2) where id = $1', v_slot || '_sent_at')
      using p_appointment_id, v_delivered;
    return query select 'already_delivered'::text, v_starts, v_gen, null::timestamptz;
    return;
  end if;

  if p_channel = 'sms' then
    v_claimed := public.claim_sms_send(p_appointment_id, p_kind);
  else
    v_claimed := public.claim_email_send(p_appointment_id, p_kind);
  end if;
  if not v_claimed then
    return query select 'not_claimed'::text, v_starts, v_gen, null::timestamptz;
    return;
  end if;

  execute format('select %I from public.appointments where id = $1', v_slot || '_claimed_at')
    into v_token using p_appointment_id;
  return query select 'claimed'::text, v_starts, v_gen, v_token;
end;
$$;
revoke all on function public.claim_appointment_reminder_v2(uuid, text, text, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.claim_appointment_reminder_v2(uuid, text, text, timestamptz, timestamptz) to service_role;

create or replace function public.appointment_reminder_claim_is_current(
  p_appointment_id uuid,
  p_channel        text,
  p_kind           text,
  p_generation     bigint,
  p_claim_token    timestamptz,
  p_starts_at      timestamptz
) returns boolean
language plpgsql stable security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_status text;
  v_starts timestamptz;
  v_gen    bigint;
  v_token  timestamptz;
begin
  if p_appointment_id is null or p_generation is null or p_claim_token is null or p_starts_at is null
     or p_channel is null or p_channel not in ('email', 'sms')
     or p_kind is null or p_kind not in ('reminder_24h', 'reminder_2h') then
    return false;
  end if;
  select a.status, a.starts_at, a.reminder_generation
    into v_status, v_starts, v_gen
    from public.appointments a
   where a.id = p_appointment_id;
  if not found then
    return false;
  end if;
  execute format('select %I from public.appointments where id = $1',
                 case when p_channel = 'sms' then 'sms_' else '' end || p_kind || '_claimed_at')
    into v_token using p_appointment_id;
  return v_status = 'confirmed'
     and v_gen = p_generation
     and v_starts = p_starts_at
     and v_token is not distinct from p_claim_token;
end;
$$;
revoke all on function public.appointment_reminder_claim_is_current(uuid, text, text, bigint, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.appointment_reminder_claim_is_current(uuid, text, text, bigint, timestamptz, timestamptz) to service_role;

create or replace function public.record_appointment_reminder_v2(
  p_appointment_id uuid,
  p_channel        text,
  p_kind           text,
  p_generation     bigint,
  p_claim_token    timestamptz,
  p_starts_at      timestamptz,
  p_success        boolean
) returns text
language plpgsql security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_studio uuid;
  v_starts timestamptz;
  v_gen    bigint;
  v_slot   text;
  v_now    timestamptz := now();
begin
  if p_appointment_id is null or p_generation is null or p_claim_token is null or p_starts_at is null or p_success is null
     or p_channel is null or p_channel not in ('email', 'sms')
     or p_kind is null or p_kind not in ('reminder_24h', 'reminder_2h') then
    return 'invalid_input';
  end if;
  v_slot := case when p_channel = 'sms' then 'sms_' else '' end || p_kind;

  select a.studio_id, a.starts_at, a.reminder_generation
    into v_studio, v_starts, v_gen
    from public.appointments a
   where a.id = p_appointment_id
     for no key update;
  if not found then
    return 'not_found';
  end if;

  -- Constraint: the history records the start time the send served, whatever happened to the appointment since.
  if p_success then
    insert into public.appointment_reminder_deliveries (appointment_id, studio_id, channel, kind, starts_at, generation, delivered_at)
    values (p_appointment_id, v_studio, p_channel, p_kind, p_starts_at, p_generation, v_now)
    on conflict (appointment_id, channel, kind, starts_at) do nothing;
  end if;

  if v_gen = p_generation and v_starts = p_starts_at then
    execute format(
      'update public.appointments
          set %1$I = case when $2 then coalesce(%1$I, $3) else %1$I end,
              %2$I = case when %2$I is not distinct from $4 then null else %2$I end
        where id = $1',
      v_slot || '_sent_at', v_slot || '_claimed_at')
      using p_appointment_id, p_success, v_now, p_claim_token;
    return 'recorded';
  end if;

  -- Constraint: a send for an earlier start stamps nothing on the current slot; it only gives back its own claim.
  execute format('update public.appointments set %1$I = null where id = $1 and %1$I is not distinct from $2', v_slot || '_claimed_at')
    using p_appointment_id, p_claim_token;
  return 'stale';
end;
$$;
revoke all on function public.record_appointment_reminder_v2(uuid, text, text, bigint, timestamptz, timestamptz, boolean) from public, anon, authenticated;
grant execute on function public.record_appointment_reminder_v2(uuid, text, text, bigint, timestamptz, timestamptz, boolean) to service_role;

commit;
