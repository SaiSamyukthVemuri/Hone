-- ORDER: apply this BEFORE the application change ships
-- Pause and drain both reminder workers before changing versions. Pre-0507 claims did not bind a start.
-- Old workers can still claim a new start, but cannot take over an unresolved or accepted handoff.
-- Only in-place staff time changes rearm the four slots. Confirmation, 7d and 3d intake are independent.

begin;
set local lock_timeout = '5s';

do $$
begin
  if (select md5(p.prosrc) from pg_proc p
       where p.oid = to_regprocedure('public.move_appointment_core(text,uuid,uuid,uuid,uuid,timestamptz,timestamptz,timestamptz,boolean)'))
     is distinct from 'd1deef17cf5cbe9f69f4e5e20f62c16e' then
    raise exception '0507: the live move_appointment_core does not match the reviewed 0220 body' using errcode = 'check_violation';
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
  attempts       integer not null default 0 check (attempts >= 0),
  state          text not null check (state in ('legacy_hold','legacy_unbounded','legacy_pending',
                                              'prepared','pending','unknown','accepted','released')),
  claim_token    timestamptz,
  delivered_at   timestamptz,
  updated_at     timestamptz not null default clock_timestamp(),
  constraint appointment_reminder_deliveries_once unique (appointment_id, channel, kind, starts_at)
);
alter table public.appointment_reminder_deliveries enable row level security;
revoke all on table public.appointment_reminder_deliveries from public, anon, authenticated, service_role;
comment on table public.appointment_reminder_deliveries is
  '0507 SMS-03: one durable reminder key per appointment, start, interval and channel. Pending or unknown is not proof of delivery.';

-- A legacy attempt cannot prove which start it served or whether a provider timeout was an acceptance.
-- Keep the original timestamps on the appointment. Do not invent deliveries for its historical starts.
insert into public.appointment_reminder_deliveries
  (appointment_id, studio_id, channel, kind, starts_at, generation, attempts, state, claim_token, delivered_at)
select a.id, a.studio_id, v.channel, v.kind, a.starts_at, 0, v.attempts, 'legacy_hold', v.claimed, v.sent
  from public.appointments a
  cross join lateral (values
    ('email','reminder_24h',a.reminder_24h_sent_at,a.reminder_24h_claimed_at,a.reminder_24h_send_attempts),
    ('email','reminder_2h',a.reminder_2h_sent_at,a.reminder_2h_claimed_at,a.reminder_2h_send_attempts),
    ('sms','reminder_24h',a.sms_reminder_24h_sent_at,a.sms_reminder_24h_claimed_at,a.sms_reminder_24h_send_attempts),
    ('sms','reminder_2h',a.sms_reminder_2h_sent_at,a.sms_reminder_2h_claimed_at,a.sms_reminder_2h_send_attempts)
  ) as v(channel, kind, sent, claimed, attempts)
 where v.sent is not null or v.claimed is not null or v.attempts > 0;

do $$
declare
  r record;
  v_previous timestamptz;
begin
  for r in
    select h.*, a.details->>'previous_starts_at' as prior
      from public.appointment_reminder_deliveries h
      join public.appointment_audit a on a.appointment_id=h.appointment_id
     where a.action in ('moved','moved_and_reassigned')
  loop
    begin
      v_previous := r.prior::timestamptz;
    exception when data_exception then
      v_previous := null;
    end;
    if v_previous is null or not isfinite(v_previous) then
      update public.appointment_reminder_deliveries set state='legacy_unbounded' where id=r.id;
    else
      insert into public.appointment_reminder_deliveries
        (appointment_id,studio_id,channel,kind,starts_at,generation,state)
      values (r.appointment_id,r.studio_id,r.channel,r.kind,v_previous,0,'legacy_hold')
      on conflict (appointment_id,channel,kind,starts_at) do nothing;
    end if;
  end loop;
end;
$$;

-- 0049 and 0098 have no claim token on settlement. Their claims must reserve the same key even after
-- an application rollback. The V2 command converts only its own reservation to prepared in this transaction.
create function public.guard_timed_reminder_claim()
returns trigger language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_channel text := tg_argv[0];
  v_kind text := tg_argv[1];
  v_slot text := case when v_channel='sms' then 'sms_' else '' end || v_kind;
  v_old jsonb := to_jsonb(old);
  v_new jsonb := to_jsonb(new);
  v_token timestamptz := (v_new->>(v_slot || '_claimed_at'))::timestamptz;
  v_sent timestamptz := (v_new->>(v_slot || '_sent_at'))::timestamptz;
  v_prior public.appointment_reminder_deliveries;
  v_attempts integer;
begin
  if v_token is not null and (v_new->>(v_slot || '_send_attempts'))::integer >
                             (v_old->>(v_slot || '_send_attempts'))::integer then
    if exists (select 1 from public.appointment_reminder_deliveries d
                where d.appointment_id=old.id and d.channel=v_channel and d.kind=v_kind
                  and d.state in ('legacy_unbounded','legacy_pending')) then return null; end if;
    v_token := clock_timestamp();
    insert into public.appointment_reminder_deliveries as d
      (appointment_id,studio_id,channel,kind,starts_at,generation,state,claim_token,attempts)
    values (old.id,old.studio_id,v_channel,v_kind,old.starts_at,old.reminder_generation,'legacy_pending',v_token,
            (v_new->>(v_slot || '_send_attempts'))::integer)
    on conflict (appointment_id,channel,kind,starts_at) do update
      set generation=excluded.generation, state='legacy_pending', claim_token=excluded.claim_token,
          attempts=greatest(d.attempts+1,excluded.attempts), updated_at=clock_timestamp()
      where d.state in ('released','prepared') and d.attempts<3
    returning d.attempts into v_attempts;
    if not found then return null; end if;
    new := jsonb_populate_record(new,jsonb_build_object(v_slot || '_claimed_at',v_token,v_slot || '_send_attempts',v_attempts));
  elsif v_token is null and v_old->>(v_slot || '_claimed_at') is not null then
    select d.* into v_prior from public.appointment_reminder_deliveries d
     where d.appointment_id=old.id and d.channel=v_channel and d.kind=v_kind and d.state='legacy_pending'
       and d.claim_token=(v_old->>(v_slot || '_claimed_at'))::timestamptz for update;
    if found then
      -- Legacy SMS marks ambiguous outcomes sent. An email failure can be a lost acknowledgement.
      update public.appointment_reminder_deliveries
         set state=case when v_sent is not null then 'legacy_hold' when v_channel='sms' then 'released' else 'unknown' end,
             delivered_at=v_sent, updated_at=clock_timestamp()
       where id=v_prior.id;
      if v_prior.generation<>old.reminder_generation or v_prior.starts_at<>old.starts_at then
        new := jsonb_populate_record(new,jsonb_build_object(v_slot || '_sent_at',v_old->(v_slot || '_sent_at')));
      end if;
    end if;
  end if;
  return new;
end $$;
revoke all on function public.guard_timed_reminder_claim() from public, anon, authenticated, service_role;
create trigger guard_email_reminder_24h before update of reminder_24h_claimed_at on public.appointments
  for each row execute function public.guard_timed_reminder_claim('email','reminder_24h');
create trigger guard_email_reminder_2h before update of reminder_2h_claimed_at on public.appointments
  for each row execute function public.guard_timed_reminder_claim('email','reminder_2h');
create trigger guard_sms_reminder_24h before update of sms_reminder_24h_claimed_at on public.appointments
  for each row execute function public.guard_timed_reminder_claim('sms','reminder_24h');
create trigger guard_sms_reminder_2h before update of sms_reminder_2h_claimed_at on public.appointments
  for each row execute function public.guard_timed_reminder_claim('sms','reminder_2h');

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
         -- A move gets a new budget only on a previously untouched start.
         reminder_24h_send_attempts = coalesce((select d.attempts from public.appointment_reminder_deliveries d
           where d.appointment_id=a.id and d.channel='email' and d.kind='reminder_24h' and d.starts_at=a.starts_at),0),
         reminder_2h_send_attempts = coalesce((select d.attempts from public.appointment_reminder_deliveries d
           where d.appointment_id=a.id and d.channel='email' and d.kind='reminder_2h' and d.starts_at=a.starts_at),0),
         sms_reminder_24h_send_attempts = coalesce((select d.attempts from public.appointment_reminder_deliveries d
           where d.appointment_id=a.id and d.channel='sms' and d.kind='reminder_24h' and d.starts_at=a.starts_at),0),
         sms_reminder_2h_send_attempts = coalesce((select d.attempts from public.appointment_reminder_deliveries d
           where d.appointment_id=a.id and d.channel='sms' and d.kind='reminder_2h' and d.starts_at=a.starts_at),0)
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

  -- 0507 (SMS-03): a new start time earns its own reminders. Reassigning at the same time keeps them.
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

  -- Constraint: a stamped slot answers not_claimed, exactly as the claims before 0507 did.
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
  update public.appointment_reminder_deliveries d set state='prepared', updated_at=clock_timestamp()
   where d.appointment_id=p_appointment_id and d.channel=p_channel and d.kind=p_kind
     and d.starts_at=v_starts and d.generation=v_gen and d.state='legacy_pending' and d.claim_token=v_token;
  if not found then raise exception '0507: timed claim has no matching hold'; end if;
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
     and v_token is not distinct from p_claim_token
     and exists (select 1 from public.appointment_reminder_deliveries d
                  where d.appointment_id=p_appointment_id and d.channel=p_channel and d.kind=p_kind
                    and d.starts_at=p_starts_at and d.generation=p_generation and d.claim_token=p_claim_token
                    and d.state='prepared');
end;
$$;
revoke all on function public.appointment_reminder_claim_is_current(uuid, text, text, bigint, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.appointment_reminder_claim_is_current(uuid, text, text, bigint, timestamptz, timestamptz) to service_role;

-- This is the last operation before provider dispatch. Only a positive reply to the prepared -> pending
-- transition authorizes handoff. A timeout, a repeat of this RPC or an unrecorded result cannot authorize it again.
create function public.begin_appointment_reminder_handoff(
  p_appointment_id uuid, p_channel text, p_kind text, p_generation bigint, p_claim_token timestamptz,
  p_starts_at timestamptz, p_studio_id uuid, p_client_id uuid, p_destination_digest text, p_timezone text,
  p_intake_only boolean
) returns boolean language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  v_destination text;
  v_allowed boolean;
begin
  if p_intake_only is null or p_destination_digest is null or p_client_id is null or p_studio_id is null then
    return false;
  end if;
  perform 1 from public.appointments a where a.id=p_appointment_id and a.studio_id=p_studio_id
    and a.client_id=p_client_id and a.starts_at>clock_timestamp() for no key update;
  if not found or public.appointment_reminder_claim_is_current(
       p_appointment_id,p_channel,p_kind,p_generation,p_claim_token,p_starts_at) is not true then
    return false;
  end if;
  select case when p_channel='email' then coalesce(c.email,c.pending_email) else c.sms_phone end,
         case when p_channel='sms' then not p_intake_only and c.sms_consent_at is not null
                   and (c.sms_opted_out_at is null or c.sms_opt_out_source='twilio_stop')
                   and (case when p_kind='reminder_24h' then s.send_24h_sms_reminders else s.send_2h_sms_reminders end)
              when p_intake_only then s.send_intake_reminders is not false
              when p_kind='reminder_24h' then s.send_24h_reminders else s.send_2h_reminders end
    into v_destination,v_allowed
    from public.clients c join public.studios s on s.id=c.studio_id
   where c.id=p_client_id and s.id=p_studio_id and c.archived_at is null and s.timezone is not distinct from p_timezone;
  if v_allowed is not true or nullif(v_destination,'') is null
     or encode(sha256(convert_to(p_appointment_id::text||chr(10)||v_destination,'UTF8')),'hex') <> p_destination_digest then
    return false;
  end if;
  if p_channel='sms' and public.studio_sms_paused(p_studio_id) is not false then return false; end if;
  -- Compatibility: 0466 is optional on predecessors. A present preference can only restrict a send.
  if to_regclass('public.client_reminder_preferences') is not null then
    if exists (select 1 from public.client_reminder_preferences p where p.studio_id=p_studio_id and p.client_id=p_client_id
                 and p.reminder=p_channel||'_'||substr(p_kind,10) and p.enabled is not true) then return false; end if;
  end if;
  update public.appointment_reminder_deliveries d set state='pending', updated_at=clock_timestamp()
   where d.appointment_id=p_appointment_id and d.studio_id=p_studio_id and d.channel=p_channel and d.kind=p_kind
     and d.generation=p_generation and d.starts_at=p_starts_at and d.claim_token=p_claim_token and d.state='prepared';
  return found;
end $$;
revoke all on function public.begin_appointment_reminder_handoff(uuid,text,text,bigint,timestamptz,timestamptz,uuid,uuid,text,text,boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.begin_appointment_reminder_handoff(uuid,text,text,bigint,timestamptz,timestamptz,uuid,uuid,text,text,boolean)
  to service_role;

create or replace function public.record_appointment_reminder_v2(
  p_appointment_id uuid,
  p_channel        text,
  p_kind           text,
  p_generation     bigint,
  p_claim_token    timestamptz,
  p_starts_at      timestamptz,
  p_success        boolean,
  p_uncertain      boolean default false,
  p_handoff        boolean default false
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
     or p_handoff is null or p_uncertain is null or (p_uncertain and not p_handoff)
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

  -- A failed preflight must never release another worker's pending handoff, even on a repeated token.
  update public.appointment_reminder_deliveries d
     set state=case when p_uncertain then 'unknown' when p_success then 'accepted' else 'released' end,
         delivered_at=case when p_success then v_now end, updated_at=clock_timestamp()
   where d.appointment_id=p_appointment_id and d.studio_id=v_studio and d.channel=p_channel and d.kind=p_kind
     and d.starts_at=p_starts_at and d.generation=p_generation and d.claim_token=p_claim_token
     and d.state=case when p_handoff then 'pending' else 'prepared' end;
  if not found then return 'stale'; end if;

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
revoke all on function public.record_appointment_reminder_v2(uuid, text, text, bigint, timestamptz, timestamptz, boolean, boolean, boolean) from public, anon, authenticated;
grant execute on function public.record_appointment_reminder_v2(uuid, text, text, bigint, timestamptz, timestamptz, boolean, boolean, boolean) to service_role;

commit;
