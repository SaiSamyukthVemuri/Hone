-- ORDER: apply this BEFORE the application change ships
-- 0606: support access. A Hone operator asks to look at named parts of one studio, that studio's owner allows or refuses it.
--   1. request_support_access: the operator's request, with a reason, the parts and the length. It opens nothing.
--   2. answer_support_request, stop_my_support_access: the owner's Allow, Refuse and Stop. Only an active owner of that studio.
--   3. open_support_part: the ONLY way to read a part. In one transaction it checks the studio, the operator, the part, the
--      owner's yes, Stop and the end time, writes down that the part was opened, and returns it. Nothing has to close access.
--   4. my_support_sessions, my_support_notice: what the owner reads. The whole history, with each part that was opened. The
--      operator reads the same history through hone_support_history. No role reads or writes the two tables themselves.
-- The parts are the schedule, services and settings, and messages sent. No part reads a client record: no contact, no client
-- or visit id, no note, no chart, no form, no message text and no recipient. A client part does not exist here. Two names
-- come back as the studio typed them: a practitioner's in the schedule and a service's in the settings.
-- Every request, answer and stop names its person, in the history of both sides and in admin_action_events. Nobody answers a
-- request that they made themselves, also when they own the studio.
-- No command writes anything into a studio. The operator gets no practitioner row and never acts as the owner.
-- New objects only. No existing table, function or row changes.
-- Rollback: supabase/rollbacks/0606_support_access.down.sql, only while no request exists: the history is kept.
-- Proved in tests/db/support-access-0606.db.test.ts.
begin;
set local lock_timeout = '5s';

create table public.hone_support_sessions (
  id             uuid primary key default gen_random_uuid(),
  studio_id      uuid not null references public.studios (id) on delete restrict,
  operator_id    uuid not null,
  operator_email text not null,
  reason         text not null check (char_length(btrim(reason)) between 10 and 500),
  parts          text[] not null check (cardinality(parts) between 1 and 3 and parts <@ array['schedule', 'settings', 'messages']),
  minutes        integer not null check (minutes in (30, 120, 1440)),
  asked_at       timestamptz not null default now(),
  answer_by      timestamptz not null default now() + interval '7 days',
  answer         text check (answer in ('allowed', 'refused')),
  answered_at    timestamptz,
  answered_by    uuid,
  answered_by_email text,
  ends_at        timestamptz,
  stopped_at     timestamptz,
  stopped_by     uuid,
  stopped_by_email text,
  stopped_side   text check (stopped_side in ('studio', 'hone')),
  constraint hone_support_sessions_answered check ((answer is null) = (answered_at is null) and (answer is null) = (answered_by is null)
    and (answer is null) = (answered_by_email is null)),
  constraint hone_support_sessions_ends check (case when answer = 'allowed'
    then ends_at is not null and ends_at = answered_at + make_interval(mins => minutes) else ends_at is null end),
  constraint hone_support_sessions_stopped check ((stopped_at is null) = (stopped_by is null) and (stopped_at is null) = (stopped_side is null)
    and (stopped_at is null) = (stopped_by_email is null)
    and (stopped_at is null or answer is distinct from 'refused'))
);
create index hone_support_sessions_studio on public.hone_support_sessions (studio_id, asked_at desc);

create table public.hone_support_views (
  id         uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.hone_support_sessions (id) on delete restrict,
  part       text not null check (part in ('schedule', 'settings', 'messages')),
  viewed_at  timestamptz not null default now()
);
create index hone_support_views_session on public.hone_support_views (session_id, viewed_at);

create function public.hone_support_sessions_guard() returns trigger
language plpgsql set search_path = pg_catalog, pg_temp as $$
declare
  answer_fields constant text[] := array['answer', 'answered_at', 'answered_by', 'answered_by_email', 'ends_at'];
  stop_fields constant text[] := array['stopped_at', 'stopped_by', 'stopped_by_email', 'stopped_side'];
begin
  if tg_op <> 'UPDATE' then
    raise exception 'hone_support_sessions: a request is never deleted' using errcode = '23514';
  end if;
  if to_jsonb(new) - answer_fields - stop_fields is distinct from to_jsonb(old) - answer_fields - stop_fields
     or (old.answer is not null and (new.answer, new.answered_at, new.answered_by, new.answered_by_email, new.ends_at)
       is distinct from (old.answer, old.answered_at, old.answered_by, old.answered_by_email, old.ends_at))
     or old.stopped_at is not null then
    raise exception 'hone_support_sessions: a request, its answer and its end never change' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger hone_support_sessions_guard before update or delete on public.hone_support_sessions
  for each row execute function public.hone_support_sessions_guard();
create trigger hone_support_sessions_truncate_guard before truncate on public.hone_support_sessions
  for each statement execute function public.hone_support_sessions_guard();

create function public.hone_support_views_guard() returns trigger
language plpgsql set search_path = pg_catalog, pg_temp as $$
begin
  raise exception 'hone_support_views: what was opened never changes' using errcode = '23514';
end $$;
create trigger hone_support_views_guard before update or delete on public.hone_support_views
  for each row execute function public.hone_support_views_guard();
create trigger hone_support_views_truncate_guard before truncate on public.hone_support_views
  for each statement execute function public.hone_support_views_guard();

create function public.hone_support_state(s public.hone_support_sessions) returns text
language sql stable set search_path = '' as $$
  select case
    when s.answer = 'refused' then 'refused'
    when s.answer is null and s.stopped_at is not null then 'withdrawn'
    when s.answer is null and now() >= s.answer_by then 'unanswered'
    when s.answer is null then 'waiting'
    when s.stopped_at is not null then 'stopped'
    when now() >= s.ends_at then 'ended'
    else 'open' end;
$$;

-- The sign-in address of the person calling, kept with what they did so that it stays readable.
create function public.hone_support_my_email() returns text
language sql stable security definer set search_path = '' as $$
  select coalesce(nullif(btrim(u.email), ''), 'unknown address') from auth.users u where u.id = auth.uid();
$$;

create function public.hone_support_owner_audit(p_studio uuid, p_session uuid, p_action text) returns void
language sql security definer set search_path = '' as $$
  insert into public.admin_action_events(actor_user_id, actor_email, actor_role, studio_id, target_type, target_id, action, outcome, source, metadata)
  values (auth.uid(), public.hone_support_my_email(), 'owner', p_studio, 'support_access', p_session::text, p_action, 'succeeded', 'studio',
    jsonb_build_object('by', 'studio owner'));
$$;

-- One request or open access for each studio at a time, so an owner never has two to weigh against each other. An owner
-- other than the operator has to exist, because nobody answers their own request.
create function public.request_support_access(p_studio uuid, p_reason text, p_parts text[], p_minutes integer, p_actor uuid, p_actor_email text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
begin
  perform public.platform_rollout_check_actor(p_actor, p_actor_email);
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('hone_support_access:' || p_studio::text, 0));
  if not exists (select 1 from public.practitioners p where p.studio_id = p_studio and p.role = 'owner' and p.active and p.user_id <> p_actor) then
    return jsonb_build_object('status', 'no_owner');
  end if;
  if exists (select 1 from public.hone_support_sessions s where s.studio_id = p_studio and public.hone_support_state(s) in ('waiting', 'open')) then
    return jsonb_build_object('status', 'already');
  end if;
  insert into public.hone_support_sessions(studio_id, operator_id, operator_email, reason, parts, minutes)
  values (p_studio, p_actor, p_actor_email, btrim(p_reason),
    (select array_agg(distinct x order by x) from unnest(p_parts) x), p_minutes)
  returning id into v_id;
  perform public.hone_commercial_audit(p_actor, p_actor_email, p_studio, 'support_access', v_id::text, 'support_access_requested',
    jsonb_build_object('parts', to_jsonb(p_parts), 'minutes', p_minutes));
  return jsonb_build_object('status', 'asked', 'id', v_id);
end $$;

-- Hone takes a request back, or ends open access early.
create function public.stop_support_access(p_studio uuid, p_session uuid, p_actor uuid, p_actor_email text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  s public.hone_support_sessions;
begin
  perform public.platform_rollout_check_actor(p_actor, p_actor_email);
  select * into s from public.hone_support_sessions x where x.id = p_session and x.studio_id = p_studio for update;
  if not found or public.hone_support_state(s) not in ('waiting', 'open') then
    return jsonb_build_object('status', 'changed');
  end if;
  update public.hone_support_sessions set stopped_at = now(), stopped_by = p_actor, stopped_by_email = p_actor_email, stopped_side = 'hone' where id = s.id;
  perform public.hone_commercial_audit(p_actor, p_actor_email, p_studio, 'support_access', s.id::text,
    case when s.answer is null then 'support_access_withdrawn' else 'support_access_stopped' end, '{}'::jsonb);
  return jsonb_build_object('status', 'stopped');
end $$;

create function public.answer_support_request(p_studio uuid, p_session uuid, p_allow boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  s public.hone_support_sessions;
begin
  if p_allow is null or public.is_studio_owner(p_studio) is not true then
    return jsonb_build_object('status', 'not_owner');
  end if;
  select * into s from public.hone_support_sessions x where x.id = p_session and x.studio_id = p_studio for update;
  if not found or public.hone_support_state(s) <> 'waiting' then
    return jsonb_build_object('status', 'changed');
  end if;
  if s.operator_id = auth.uid() then return jsonb_build_object('status', 'own_request'); end if;
  update public.hone_support_sessions
     set answer = case when p_allow then 'allowed' else 'refused' end, answered_at = now(), answered_by = auth.uid(),
       answered_by_email = public.hone_support_my_email(), ends_at = case when p_allow then now() + make_interval(mins => s.minutes) end
   where id = s.id;
  perform public.hone_support_owner_audit(p_studio, s.id, case when p_allow then 'support_access_allowed' else 'support_access_refused' end);
  return jsonb_build_object('status', case when p_allow then 'allowed' else 'refused' end);
end $$;

create function public.stop_my_support_access(p_studio uuid, p_session uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  s public.hone_support_sessions;
begin
  if public.is_studio_owner(p_studio) is not true then
    return jsonb_build_object('status', 'not_owner');
  end if;
  select * into s from public.hone_support_sessions x where x.id = p_session and x.studio_id = p_studio for update;
  if not found or public.hone_support_state(s) <> 'open' then
    return jsonb_build_object('status', 'changed');
  end if;
  update public.hone_support_sessions set stopped_at = now(), stopped_by = auth.uid(), stopped_by_email = public.hone_support_my_email(), stopped_side = 'studio'
   where id = s.id;
  perform public.hone_support_owner_audit(p_studio, s.id, 'support_access_stopped');
  return jsonb_build_object('status', 'stopped');
end $$;

-- The lock on the row makes Stop and a read take turns: once Stop has answered, no read begun before it is still open.
create function public.open_support_part(p_studio uuid, p_session uuid, p_part text, p_actor uuid, p_actor_email text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  s public.hone_support_sessions;
  tz text;
  day_from date;
  since timestamptz := now() - interval '30 days';
  v jsonb;
begin
  perform public.platform_rollout_check_actor(p_actor, p_actor_email);
  select * into s from public.hone_support_sessions x where x.id = p_session and x.studio_id = p_studio for share;
  if not found then return jsonb_build_object('status', 'not_found'); end if;
  if s.operator_id <> p_actor then return jsonb_build_object('status', 'other_operator'); end if;
  if public.hone_support_state(s) <> 'open' then return jsonb_build_object('status', public.hone_support_state(s)); end if;
  if p_part is null or not p_part = any (s.parts) then return jsonb_build_object('status', 'part_not_allowed'); end if;
  insert into public.hone_support_views(session_id, part) values (s.id, p_part);

  select t.timezone into strict tz from public.studios t where t.id = p_studio;
  if p_part = 'schedule' then
    day_from := (now() at time zone tz)::date - 7;
    select jsonb_build_object('rows', coalesce(jsonb_agg(to_jsonb(r) order by r.starts_at), '[]'::jsonb)) into v from (
      select a.starts_at, a.ends_at, a.status, p.display_name as practitioner
        from public.appointments a
        left join public.practitioners p on p.id = a.practitioner_id and p.studio_id = a.studio_id
       where a.studio_id = p_studio and a.starts_at >= day_from::timestamp at time zone tz
         and a.starts_at < (day_from + 36)::timestamp at time zone tz
       order by a.starts_at limit 1000) r;
  elsif p_part = 'settings' then
    select jsonb_build_object(
      'services', (select coalesce(jsonb_agg(to_jsonb(r) order by r.active desc, r.sort_order, r.name), '[]'::jsonb) from (
        select x.name, x.default_duration_minutes, x.price_cents, x.active, x.sort_order from public.services x where x.studio_id = p_studio) r),
      'hours', (select coalesce(jsonb_agg(to_jsonb(r) order by r.day_of_week), '[]'::jsonb) from (
        select h.day_of_week, h.is_open, h.open_time, h.close_time from public.studio_availability_default h where h.studio_id = p_studio) r),
      'studio', (select to_jsonb(r) from (
        select t.default_appointment_duration_minutes, t.buffer_minutes, t.public_booking_horizon_months, t.client_cancellation_enabled,
          t.client_reschedule_enabled, t.send_confirmation_emails, t.send_24h_reminders, t.send_2h_reminders, t.send_confirmation_sms,
          t.send_24h_sms_reminders, t.send_2h_sms_reminders from public.studios t where t.id = p_studio) r)) into v;
  else
    select jsonb_build_object('rows', coalesce(jsonb_agg(to_jsonb(r) order by r.created_at desc), '[]'::jsonb)) into v from (
      select * from (
        select 'email' as channel, m.purpose, m.status, m.skip_reason, m.created_at from public.email_outbound_messages m
         where m.studio_id = p_studio and m.created_at >= since
        union all
        select 'text', m.purpose, m.status, m.skip_reason, m.created_at from public.sms_outbound_messages m
         where m.studio_id = p_studio and m.created_at >= since) u
      order by u.created_at desc limit 1000) r;
  end if;
  return jsonb_build_object('status', 'open', 'ends_at', s.ends_at, 'timezone', tz, 'data', v);
end $$;

-- Newest first, 20 at a time; the 21st says that there is more.
create function public.hone_support_history(p_studio uuid, p_before timestamptz default null)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', s.id, 'operator', s.operator_email, 'reason', s.reason, 'parts', to_jsonb(s.parts), 'minutes', s.minutes,
      'state', public.hone_support_state(s), 'asked_at', s.asked_at, 'answer_by', s.answer_by, 'answered_at', s.answered_at,
      'answered_by', s.answered_by_email, 'ends_at', s.ends_at, 'stopped_at', s.stopped_at, 'stopped_side', s.stopped_side,
      'stopped_by', s.stopped_by_email,
      'views', (select coalesce(jsonb_agg(jsonb_build_object('part', w.part, 'at', w.viewed_at) order by w.viewed_at, w.id), '[]'::jsonb)
        from public.hone_support_views w where w.session_id = s.id)) order by s.asked_at desc), '[]'::jsonb)
  from (select x.* from public.hone_support_sessions x where x.studio_id = p_studio and (p_before is null or x.asked_at < p_before)
        order by x.asked_at desc limit 21) s;
$$;

create function public.my_support_sessions(p_studio uuid, p_before timestamptz default null)
returns jsonb language sql stable security definer set search_path = '' as $$
  select public.hone_support_history(p_studio, p_before) where public.is_studio_owner(p_studio);
$$;

create function public.my_support_notice(p_studio uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('state', public.hone_support_state(s), 'ends_at', s.ends_at)
  from public.hone_support_sessions s
  where s.studio_id = p_studio and public.is_studio_owner(p_studio) and public.hone_support_state(s) in ('waiting', 'open')
  order by s.asked_at desc limit 1;
$$;

do $$
declare
  t text;
  f regprocedure;
begin
  foreach t in array array['hone_support_sessions', 'hone_support_views'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', t);
  end loop;
  for f in select p.oid::regprocedure from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('hone_support_sessions_guard', 'hone_support_views_guard', 'hone_support_state', 'hone_support_my_email', 'hone_support_owner_audit',
      'request_support_access', 'stop_support_access', 'answer_support_request', 'stop_my_support_access', 'open_support_part',
      'hone_support_history', 'my_support_sessions', 'my_support_notice') loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', f);
  end loop;
end $$;
grant execute on function public.request_support_access(uuid, text, text[], integer, uuid, text) to service_role;
grant execute on function public.stop_support_access(uuid, uuid, uuid, text) to service_role;
grant execute on function public.open_support_part(uuid, uuid, text, uuid, text) to service_role;
grant execute on function public.hone_support_history(uuid, timestamptz) to service_role;
grant execute on function public.answer_support_request(uuid, uuid, boolean) to authenticated;
grant execute on function public.stop_my_support_access(uuid, uuid) to authenticated;
grant execute on function public.my_support_sessions(uuid, timestamptz) to authenticated;
grant execute on function public.my_support_notice(uuid) to authenticated;

comment on table public.hone_support_sessions is
  '0606. Each time Hone asked to look at a studio: who, why, which parts, how long, what was answered and by whom, how it ended and by whom. Never changed or deleted.';
comment on table public.hone_support_views is '0606. Each part an operator opened, and when. Never changed or deleted.';

commit;
