-- ORDER: apply this BEFORE the application change ships
-- 0632: what an operator can do to a whole studio: suspend it, archive it, give access back, take one person out, ask for deletion,
-- and pause or resume what Hone charges. Needs 0605 and 0631.
-- A closed studio has no active member. Every rule in this database and every page already asks for an active member, so there is no
-- second access rule to forget. hone_studio_closure_members keeps who was active, and only they come back. A guard refuses any other way
-- to become active meanwhile, and refuses new appointments and charts. Records, booked visits and settings are not touched.
-- studios.hone_closed_at says so to pages and message jobs that read the studio row.
-- A deletion request is a record with a second approval. Nothing here deletes a studio, a client or a file.
-- Everything is for the server only, and each command writes its own audit row in the same step.
-- Rollback: supabase/rollbacks/0632_studio_access_controls.down.sql. It stops while a studio is closed or billing is paused.
-- Proved in tests/db/studio-access-controls-0632.db.test.ts.
begin;
set local lock_timeout = '5s';

-- What this file expects to find. With anything else it stops before it changes something.
do $$
declare f record;
begin
  for f in select * from (values
    ('public.acquire_studio_capacity_lock(uuid)', 'd99f3378b2a3d3186e5ce3435b0049dd'),
    ('public.hone_admin_subscriptions(uuid)', '939c2680c801558a983a14aae361d59a'),
    ('public.hone_commercial_audit(uuid, text, uuid, text, text, text, jsonb)', 'a6c78c67574b08dd2141ce1cfcbafbc8'),
    ('public.platform_rollout_check_actor(uuid, text)', '0b708822b419f2fc6785ac7a92e4bb0c'),
    ('public.sync_hone_subscription_changes(jsonb)', '7944afa97c22b8099f96de484392add6')) v(name, body) loop
    if (select md5(prosrc) from pg_catalog.pg_proc where oid = to_regprocedure(f.name)) is distinct from f.body then
      raise exception '0632: % is not the text this file expects to find', f.name using errcode = '23514';
    end if;
  end loop;
  for f in select n.tbl || '.' || c.col as name from (values
    ('appointments', '{created_at,ends_at,id,practitioner_id,reminder_24h_sent_at,reminder_2h_sent_at,sms_reminder_24h_sent_at,sms_reminder_2h_sent_at,starts_at,status,studio_id}'),
    ('clients', '{created_at,id,name,studio_id}'),
    ('hone_checkout_consents', '{accepted_at,attempt_id,id,kind,plan,price_currency,price_minor,subscription_id,user_id}'),
    ('hone_renewal_invoices', '{attempt_id,failed_at,former_subscription,paid,voided_at,written_off_at}'),
    ('hone_signup_attempts', '{cancel_at,canceled_at,created_at,id,plan,state,studio_id,subscription_id,user_id}'),
    ('practitioners', '{active,created_at,id,role,studio_id,user_id}'),
    ('service_practitioners', '{id,practitioner_id,studio_id}'),
    ('sessions', '{created_at,ended_at,id,practitioner_id,started_at,studio_id}'),
    ('studio_receptionists', '{active,created_at,deactivated_at,id,studio_id,user_id}'),
    ('studios', '{created_at,id,name,send_24h_reminders,send_24h_sms_reminders,send_2h_reminders,send_2h_sms_reminders}')) n(tbl, cols), unnest(n.cols::text[]) c(col)
    where not exists (select 1 from pg_catalog.pg_attribute a where a.attrelid = to_regclass('public.' || n.tbl) and a.attname = c.col and a.attnum > 0 and not a.attisdropped) loop
    raise exception '0632: % is missing', f.name using errcode = '23514';
  end loop;
end $$;

create table public.hone_studio_closures (
  id               uuid primary key default gen_random_uuid(),
  studio_id        uuid not null references public.studios(id) on delete restrict,
  kind             text not null check (kind in ('suspended', 'archived')),
  billing          text not null check (billing in ('pause', 'continue', 'none')),
  reason           text not null check (length(btrim(reason)) between 1 and 500),
  started_at       timestamptz not null default now(),
  started_by       uuid not null,
  started_by_email text not null,
  ended_at         timestamptz,
  ended_by         uuid,
  ended_by_email   text,
  ended_reason     text check (length(btrim(ended_reason)) between 1 and 500),
  check ((ended_at is null) = (ended_by is null) and (ended_at is null) = (ended_reason is null))
);
create unique index hone_studio_closures_open on public.hone_studio_closures (studio_id) where ended_at is null;
create index hone_studio_closures_studio on public.hone_studio_closures (studio_id, started_at desc);

create table public.hone_studio_closure_members (
  closure_id  uuid not null references public.hone_studio_closures(id) on delete restrict,
  member_kind text not null check (member_kind in ('practitioner', 'receptionist')),
  member_id   uuid not null,
  primary key (closure_id, member_kind, member_id)
);

create table public.hone_studio_deletion_requests (
  id                 uuid primary key default gen_random_uuid(),
  studio_id          uuid not null references public.studios(id) on delete restrict,
  state              text not null default 'requested' check (state in ('requested', 'approved', 'declined', 'withdrawn')),
  reason             text not null check (length(btrim(reason)) between 1 and 1000),
  keep_until         date not null,
  retention_note     text not null check (length(btrim(retention_note)) between 1 and 1000),
  impact             jsonb not null check (jsonb_typeof(impact) = 'object'),
  requested_at       timestamptz not null default now(),
  requested_by       uuid not null,
  requested_by_email text not null,
  decided_at         timestamptz,
  decided_by         uuid,
  decided_by_email   text,
  decision_note      text check (length(btrim(decision_note)) between 1 and 1000),
  check ((state = 'requested') = (decided_at is null) and (decided_at is null) = (decided_by is null)),
  constraint second_person_approves check (state not in ('approved', 'declined') or decided_by <> requested_by)
);
create unique index hone_studio_deletion_requests_open on public.hone_studio_deletion_requests (studio_id) where state in ('requested', 'approved');

create table public.hone_billing_pauses (
  id               uuid primary key default gen_random_uuid(),
  studio_id        uuid not null references public.studios(id) on delete restrict,
  subscription_id  text not null check (length(subscription_id) between 1 and 255),
  live             boolean not null,
  reason           text not null check (length(btrim(reason)) between 1 and 500),
  state            text not null default 'asked' check (state in ('asked', 'paused', 'resuming', 'ended', 'failed')),
  asked_at         timestamptz not null default now(),
  asked_by         uuid not null,
  asked_by_email   text not null,
  paused_at        timestamptz,
  ended_at         timestamptz,
  ended_by         uuid,
  ended_by_email   text,
  ended_reason     text check (length(btrim(ended_reason)) between 1 and 500)
);
create unique index hone_billing_pauses_open on public.hone_billing_pauses (studio_id) where state in ('asked', 'paused', 'resuming');

do $$
declare t text;
begin
  foreach t in array array['hone_studio_closures', 'hone_studio_closure_members', 'hone_studio_deletion_requests', 'hone_billing_pauses'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', t);
    execute format('grant select on public.%I to service_role', t);
  end loop;
end $$;

-- What pages and message jobs read with the studio row. Whoever writes it, the trigger puts the truth there.
alter table public.studios add column hone_closed_at timestamptz;
create function public.keep_studio_closed_mark() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.hone_closed_at := (select c.started_at from public.hone_studio_closures c where c.studio_id = new.id and c.ended_at is null);
  return new;
end $$;
create trigger studio_closed_mark_is_true before insert or update of hone_closed_at on public.studios
  for each row execute function public.keep_studio_closed_mark();

create function public.refuse_member_of_closed_studio() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not new.active or (tg_op = 'UPDATE' and old.active and old.studio_id = new.studio_id) then return new; end if;
  -- The key lock waits for a closing that runs at the same moment, and the next statement then sees it.
  perform 1 from public.studios s where s.id = new.studio_id for key share;
  if exists (select 1 from public.hone_studio_closures c where c.studio_id = new.studio_id and c.ended_at is null) then
    raise exception using errcode = 'HN002', message = 'studio_access_closed';
  end if;
  return new;
end $$;
create trigger closed_studio_has_no_member before insert or update of active, studio_id on public.practitioners
  for each row execute function public.refuse_member_of_closed_studio();
create trigger closed_studio_has_no_receptionist before insert or update of active, studio_id on public.studio_receptionists
  for each row execute function public.refuse_member_of_closed_studio();

create function public.refuse_new_work_in_closed_studio() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.hone_studio_closures c where c.studio_id = new.studio_id and c.ended_at is null) then
    raise exception using errcode = 'HN002', message = 'studio_access_closed';
  end if;
  return new;
end $$;
create trigger closed_studio_takes_no_booking before insert on public.appointments
  for each row execute function public.refuse_new_work_in_closed_studio();
create trigger closed_studio_takes_no_chart before insert on public.sessions
  for each row execute function public.refuse_new_work_in_closed_studio();

-- Counts only. No client, appointment or address leaves this command.
create function public.hone_studio_impact(p_studio uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'team', (select count(*) from public.practitioners p where p.studio_id = s.id and p.active)
      + (select count(*) from public.studio_receptionists r where r.studio_id = s.id and r.active),
    'appointments', (select count(*) from public.appointments a where a.studio_id = s.id and a.status = 'confirmed' and a.starts_at > now()),
    'reminders', (select coalesce(sum(
        (s.send_24h_reminders and a.reminder_24h_sent_at is null and a.starts_at > now() + interval '24 hours')::int
        + (s.send_2h_reminders and a.reminder_2h_sent_at is null and a.starts_at > now() + interval '2 hours')::int
        + (s.send_24h_sms_reminders and a.sms_reminder_24h_sent_at is null and a.starts_at > now() + interval '24 hours')::int
        + (s.send_2h_sms_reminders and a.sms_reminder_2h_sent_at is null and a.starts_at > now() + interval '2 hours')::int), 0)
      from public.appointments a where a.studio_id = s.id and a.status = 'confirmed' and a.starts_at > now()),
    'clients', (select count(*) from public.clients c where c.studio_id = s.id),
    'charts', (select count(*) from public.sessions x where x.studio_id = s.id),
    'unpaid_invoices', (select count(*) from public.hone_signup_attempts a join public.hone_renewal_invoices i on i.attempt_id = a.id
      where a.studio_id = s.id and i.former_subscription is null and not i.paid and i.failed_at is not null and i.voided_at is null and i.written_off_at is null),
    'subscription_runs', exists (select 1 from public.hone_signup_attempts a where a.studio_id = s.id and a.state = 'paid' and a.canceled_at is null))
  from public.studios s where s.id = p_studio;
$$;

create function public.close_studio_access(p_studio uuid, p_kind text, p_billing text, p_reason text, p_actor uuid, p_actor_email text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  prior public.hone_studio_closures;
  closure uuid;
  people uuid[];
  runs boolean;
begin
  perform public.platform_rollout_check_actor(p_actor, p_actor_email);
  perform 1 from public.studios s where s.id = p_studio for update;
  if not found then return jsonb_build_object('status', 'not_found'); end if;
  select * into prior from public.hone_studio_closures c where c.studio_id = p_studio and c.ended_at is null;
  if prior.id is not null and (prior.kind = p_kind or p_kind = 'suspended') then return jsonb_build_object('status', 'already'); end if;
  runs := exists (select 1 from public.hone_signup_attempts a where a.studio_id = p_studio and a.state = 'paid' and a.canceled_at is null);
  if runs is distinct from (p_billing in ('pause', 'continue')) then return jsonb_build_object('status', 'choose_billing'); end if;
  if prior.id is not null then
    update public.hone_studio_closures set ended_at = now(), ended_by = p_actor, ended_by_email = p_actor_email, ended_reason = p_reason where id = prior.id;
  end if;
  insert into public.hone_studio_closures (studio_id, kind, billing, reason, started_by, started_by_email)
  values (p_studio, p_kind, p_billing, p_reason, p_actor, p_actor_email) returning id into closure;
  update public.studios set hone_closed_at = now() where id = p_studio;
  if prior.id is not null then
    insert into public.hone_studio_closure_members select closure, m.member_kind, m.member_id from public.hone_studio_closure_members m where m.closure_id = prior.id;
  end if;
  with gone as (update public.practitioners p set active = false where p.studio_id = p_studio and p.active returning p.id, p.user_id),
    desk as (update public.studio_receptionists r set active = false, deactivated_at = now() where r.studio_id = p_studio and r.active returning r.id, r.user_id),
    kept as (insert into public.hone_studio_closure_members
      select closure, 'practitioner', g.id from gone g union all select closure, 'receptionist', d.id from desk d)
  select array_agg(x.user_id) into people from (select user_id from gone union select user_id from desk) x where x.user_id is not null;
  -- Someone who also works in another studio stays signed in there. This studio is closed to them all the same.
  delete from auth.sessions t where t.user_id = any (people) and t.user_id <> p_actor
    and not exists (select 1 from public.practitioners p where p.user_id = t.user_id and p.active and p.studio_id <> p_studio)
    and not exists (select 1 from public.studio_receptionists r where r.user_id = t.user_id and r.active and r.studio_id <> p_studio);
  perform public.hone_commercial_audit(p_actor, p_actor_email, p_studio, 'studio', p_studio::text,
    case p_kind when 'archived' then 'studio_archived' else 'studio_suspended' end,
    jsonb_build_object('reason', p_reason, 'billing', p_billing, 'people', coalesce(cardinality(people), 0)));
  return jsonb_build_object('status', 'closed', 'closure', closure);
end $$;

create function public.reopen_studio_access(p_closure uuid, p_reason text, p_actor uuid, p_actor_email text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  c public.hone_studio_closures;
  back uuid[];
  had uuid[];
  said text;
begin
  perform public.platform_rollout_check_actor(p_actor, p_actor_email);
  select * into c from public.hone_studio_closures x where x.id = p_closure;
  if not found then return 'changed'; end if;
  perform 1 from public.studios s where s.id = c.studio_id for update;
  if exists (select 1 from public.hone_studio_deletion_requests d where d.studio_id = c.studio_id and d.state = 'approved') then return 'deletion_approved'; end if;
  begin
    update public.hone_studio_closures set ended_at = now(), ended_by = p_actor, ended_by_email = p_actor_email, ended_reason = p_reason
     where id = p_closure and ended_at is null;
    if not found then return 'changed'; end if;
    update public.studios set hone_closed_at = null where id = c.studio_id;
    -- practitioners_default_eligibility_trg (0134) gives a person who becomes active every service of the studio. The owner may have
    -- taken some away, so only the rows that were there before stay. Nobody adds one meanwhile: 0134 refuses it for an inactive person.
    select array_agg(m.member_id) into back from public.hone_studio_closure_members m where m.closure_id = p_closure and m.member_kind = 'practitioner';
    select array_agg(e.id) into had from public.service_practitioners e where e.studio_id = c.studio_id and e.practitioner_id = any (back);
    update public.practitioners p set active = true where p.id = any (back) and p.studio_id = c.studio_id;
    delete from public.service_practitioners e
     where e.studio_id = c.studio_id and e.practitioner_id = any (back) and e.id <> all (coalesce(had, '{}'));
    update public.studio_receptionists r set active = true, deactivated_at = null from public.hone_studio_closure_members m
     where m.closure_id = p_closure and m.member_kind = 'receptionist' and r.id = m.member_id and r.studio_id = c.studio_id;
    set constraints all immediate;
  exception
    -- Everything of this block is undone, so the studio stays closed as it was.
    when sqlstate 'HN001' then return 'seats_do_not_fit';
    when sqlstate 'P0001' then
      get stacked diagnostics said = message_text;
      if said in ('front_desk_seat_limit_reached', 'front_desk_not_enabled') then return said; end if;
      raise;
  end;
  perform public.hone_commercial_audit(p_actor, p_actor_email, c.studio_id, 'studio', c.studio_id::text, 'studio_reinstated',
    jsonb_build_object('reason', p_reason, 'was', c.kind));
  return 'reopened';
end $$;

-- The name for the page that a person of a closed studio sees after signing in.
create function public.closed_studio_of_person(p_user uuid) returns text
language sql stable security definer set search_path = '' as $$
  select s.name from public.hone_studio_closures c join public.hone_studio_closure_members m on m.closure_id = c.id join public.studios s on s.id = c.studio_id
   where c.ended_at is null and (exists (select 1 from public.practitioners p where m.member_kind = 'practitioner' and p.id = m.member_id and p.user_id = p_user)
      or exists (select 1 from public.studio_receptionists r where m.member_kind = 'receptionist' and r.id = m.member_id and r.user_id = p_user))
   order by c.started_at desc limit 1;
$$;

create function public.remove_studio_member_by_hone(p_studio uuid, p_kind text, p_member uuid, p_reason text, p_actor uuid, p_actor_email text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  member record;
  waits boolean;
begin
  perform public.platform_rollout_check_actor(p_actor, p_actor_email);
  if length(btrim(coalesce(p_reason, ''))) not between 1 and 500 then raise exception using errcode = '22023', message = 'reason_required'; end if;
  perform 1 from public.studios s where s.id = p_studio for update;
  if not found then return 'not_found'; end if;
  perform public.acquire_studio_capacity_lock(p_studio);
  if p_kind = 'practitioner' then
    select p.id, p.user_id, p.role::text as role, p.active into member from public.practitioners p where p.id = p_member and p.studio_id = p_studio for update;
  else
    select r.id, r.user_id, 'receptionist' as role, r.active into member from public.studio_receptionists r where r.id = p_member and r.studio_id = p_studio for update;
  end if;
  if member.id is null then return 'not_found'; end if;
  waits := exists (select 1 from public.hone_studio_closures c join public.hone_studio_closure_members m on m.closure_id = c.id
    where c.studio_id = p_studio and c.ended_at is null and m.member_kind = p_kind and m.member_id = p_member);
  if not member.active and not waits then return 'already'; end if;
  if member.role = 'owner' and not exists (
    select 1 from public.practitioners p where p.studio_id = p_studio and p.role = 'owner' and p.id <> p_member and p.user_id is not null
      and (p.active or exists (select 1 from public.hone_studio_closures c join public.hone_studio_closure_members m on m.closure_id = c.id
        where c.studio_id = p_studio and c.ended_at is null and m.member_kind = 'practitioner' and m.member_id = p.id))
  ) then return 'last_owner'; end if;
  if p_kind = 'practitioner' and exists (select 1 from public.appointments a
    where a.studio_id = p_studio and a.practitioner_id = p_member and a.status = 'confirmed' and a.starts_at > now()) then
    return 'has_future_appointments';
  end if;
  if p_kind = 'practitioner' then update public.practitioners set active = false where id = p_member;
  else update public.studio_receptionists set active = false, deactivated_at = now() where id = p_member; end if;
  delete from public.hone_studio_closure_members m using public.hone_studio_closures c
   where m.closure_id = c.id and c.studio_id = p_studio and c.ended_at is null and m.member_kind = p_kind and m.member_id = p_member;
  perform public.hone_commercial_audit(p_actor, p_actor_email, p_studio, p_kind, p_member::text, 'studio_member_removed',
    jsonb_build_object('reason', p_reason, 'role', member.role));
  return 'removed';
end $$;

create function public.request_studio_deletion(p_studio uuid, p_reason text, p_keep_until date, p_retention_note text, p_actor uuid, p_actor_email text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  request uuid;
begin
  perform public.platform_rollout_check_actor(p_actor, p_actor_email);
  perform 1 from public.studios s where s.id = p_studio for update;
  if not found then return 'not_found'; end if;
  if exists (select 1 from public.hone_studio_deletion_requests d where d.studio_id = p_studio and d.state in ('requested', 'approved')) then return 'already'; end if;
  if p_keep_until < current_date then return 'keep_until_past'; end if;
  insert into public.hone_studio_deletion_requests (studio_id, reason, keep_until, retention_note, impact, requested_by, requested_by_email)
  values (p_studio, p_reason, p_keep_until, p_retention_note, public.hone_studio_impact(p_studio), p_actor, p_actor_email) returning id into request;
  perform public.hone_commercial_audit(p_actor, p_actor_email, p_studio, 'deletion_request', request::text, 'studio_deletion_requested',
    jsonb_build_object('reason', p_reason, 'keep_until', p_keep_until));
  return 'requested';
end $$;

create function public.decide_studio_deletion(p_request uuid, p_decision text, p_note text, p_actor uuid, p_actor_email text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  d public.hone_studio_deletion_requests;
  impact jsonb;
begin
  perform public.platform_rollout_check_actor(p_actor, p_actor_email);
  if p_decision is null or p_decision not in ('approved', 'declined', 'withdrawn') then raise exception using errcode = '22023', message = 'not_a_decision'; end if;
  select * into d from public.hone_studio_deletion_requests x where x.id = p_request;
  if not found then return 'changed'; end if;
  perform 1 from public.studios s where s.id = d.studio_id for update;
  select * into d from public.hone_studio_deletion_requests x where x.id = p_request for update;
  if d.state <> 'requested' and not (d.state = 'approved' and p_decision = 'withdrawn') then return 'changed'; end if;
  if p_decision in ('approved', 'declined') and d.requested_by = p_actor then return 'needs_second_person'; end if;
  if p_decision = 'approved' then
    if not exists (select 1 from public.hone_studio_closures c where c.studio_id = d.studio_id and c.ended_at is null and c.kind = 'archived') then return 'archive_first'; end if;
    impact := public.hone_studio_impact(d.studio_id);
    if (impact ->> 'subscription_runs')::boolean or (impact ->> 'unpaid_invoices')::int > 0 or (impact ->> 'appointments')::int > 0 then return 'open_obligations'; end if;
  end if;
  update public.hone_studio_deletion_requests set state = p_decision, decided_at = now(), decided_by = p_actor, decided_by_email = p_actor_email, decision_note = p_note
   where id = p_request;
  perform public.hone_commercial_audit(p_actor, p_actor_email, d.studio_id, 'deletion_request', p_request::text, 'studio_deletion_' || p_decision,
    jsonb_build_object('note', p_note));
  return p_decision;
end $$;

-- The row is written before Stripe is asked, so an answer that never comes leaves a visible open question and not a silent one.
create function public.ask_billing_pause(p_studio uuid, p_subscription text, p_live boolean, p_reason text, p_actor uuid, p_actor_email text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  pause public.hone_billing_pauses;
begin
  perform public.platform_rollout_check_actor(p_actor, p_actor_email);
  perform 1 from public.studios s where s.id = p_studio for update;
  select * into pause from public.hone_billing_pauses b where b.studio_id = p_studio and b.state in ('asked', 'paused', 'resuming');
  if pause.state = 'asked' and pause.subscription_id = p_subscription then return jsonb_build_object('status', 'asked', 'pause', pause.id); end if;
  if pause.id is not null then return jsonb_build_object('status', 'already'); end if;
  if not exists (select 1 from public.hone_signup_attempts a where a.studio_id = p_studio and a.subscription_id = p_subscription and a.state = 'paid' and a.canceled_at is null) then
    return jsonb_build_object('status', 'no_subscription');
  end if;
  insert into public.hone_billing_pauses (studio_id, subscription_id, live, reason, asked_by, asked_by_email)
  values (p_studio, p_subscription, p_live, p_reason, p_actor, p_actor_email) returning * into pause;
  perform public.hone_commercial_audit(p_actor, p_actor_email, p_studio, 'subscription', p_studio::text, 'billing_pause_asked',
    jsonb_build_object('reason', p_reason));
  return jsonb_build_object('status', 'asked', 'pause', pause.id);
end $$;

create function public.settle_billing_pause(p_pause uuid, p_result text, p_reason text, p_actor uuid, p_actor_email text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  pause public.hone_billing_pauses;
begin
  perform public.platform_rollout_check_actor(p_actor, p_actor_email);
  if p_result is null or p_result not in ('paused', 'failed', 'resuming', 'ended') then raise exception using errcode = '22023', message = 'not_a_result'; end if;
  update public.hone_billing_pauses b set state = p_result,
    paused_at = case when p_result = 'paused' then coalesce(b.paused_at, now()) else b.paused_at end,
    ended_at = case when p_result in ('ended', 'failed') then now() end,
    ended_by = case when p_result in ('ended', 'failed') then p_actor end,
    ended_by_email = case when p_result in ('ended', 'failed') then p_actor_email end,
    ended_reason = coalesce(p_reason, b.ended_reason)
   where b.id = p_pause and (b.state, p_result) in (('asked', 'paused'), ('asked', 'failed'), ('paused', 'resuming'), ('resuming', 'resuming'), ('resuming', 'paused'), ('resuming', 'ended'))
  returning * into pause;
  if not found then return 'changed'; end if;
  perform public.hone_commercial_audit(p_actor, p_actor_email, pause.studio_id, 'subscription', pause.studio_id::text, 'billing_pause_' || p_result,
    jsonb_strip_nulls(jsonb_build_object('reason', p_reason)));
  return p_result;
end $$;

-- The history of 0630 with one more state: billing that an operator paused is not recurring money and not a failed payment.
create or replace function public.sync_hone_subscription_changes(p_prices jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  s record;
  last public.hone_subscription_changes;
  added integer := 0;
begin
  perform pg_advisory_xact_lock(hashtextextended('hone_subscription_changes', 0));
  for s in
    select a.id as attempt_id, x.studio_id, x.plan, x.cancel_at, x.canceled_at, x.unpaid_since, a.created_at,
      case when x.status = 'canceled' then 'ended'
        when exists (select 1 from public.hone_billing_pauses b where b.studio_id = x.studio_id and b.subscription_id = x.subscription_id and b.state in ('paused', 'resuming')) then 'paused'
        when x.status in ('paused', 'past_due') then 'past_due' else 'active' end as state,
      coalesce(agreed.price_minor, (p_prices ->> x.plan)::integer) as monthly_cents, coalesce(agreed.price_currency, 'usd') as currency
    from public.hone_admin_subscriptions() x
    join public.hone_signup_attempts a on a.studio_id = x.studio_id and a.subscription_id = x.subscription_id
    left join lateral (
      select c.price_minor, c.price_currency from public.hone_checkout_consents c
      where c.attempt_id = a.id and c.kind = 'recurring_charge' and c.plan = x.plan order by c.accepted_at desc limit 1
    ) agreed on true
  loop
    select * into last from public.hone_subscription_changes c where c.studio_id = s.studio_id order by c.id desc limit 1;
    if last.id is null then
      insert into public.hone_subscription_changes (attempt_id, studio_id, state, plan, price_minor, price_currency, changed_at)
      values (s.attempt_id, s.studio_id, 'active', s.plan, s.monthly_cents, s.currency,
        coalesce((select min(m.happened_at) from public.hone_money_entries m where m.attempt_id = s.attempt_id and m.kind = 'payment'), s.created_at))
      returning * into last;
      added := added + 1;
    end if;
    if (last.state, last.plan, last.price_minor, last.price_currency, last.ends_at)
        is distinct from (s.state, s.plan, s.monthly_cents, s.currency, case when s.state = 'ended' then null else s.cancel_at end) then
      insert into public.hone_subscription_changes (attempt_id, studio_id, state, plan, price_minor, price_currency, ends_at, changed_at)
      values (s.attempt_id, s.studio_id, s.state, s.plan, s.monthly_cents, s.currency, case when s.state = 'ended' then null else s.cancel_at end,
        greatest(last.changed_at, case when s.state = 'ended' then s.canceled_at when s.state = 'past_due' and last.state <> 'past_due' then s.unpaid_since else now() end));
      added := added + 1;
    end if;
  end loop;
  return added;
end $$;

alter table public.hone_sample_rows drop constraint hone_sample_rows_kind_check;
alter table public.hone_sample_rows add constraint hone_sample_rows_kind_check check (kind in ('entry', 'change', 'studio', 'person', 'cost', 'receipt',
  'invitation', 'invoice_review', 'registration_review', 'studio_state', 'issue_state', 'alert'));
create function public.keep_hone_sample_state(p_kind text, p_id text, p_body jsonb) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if p_kind is null or p_kind not in ('studio_state', 'issue_state') then raise exception using errcode = '22023', message = 'not_a_sample_state'; end if;
  perform pg_advisory_xact_lock(hashtextextended('hone_sample_rows', 0));
  if not exists (select 1 from public.hone_sample_rows where kind = 'studio') then return false; end if;
  insert into public.hone_sample_rows (kind, id, body) values (p_kind, p_id, p_body)
  on conflict (kind, id) do update set body = excluded.body;
  return true;
end $$;

do $$
declare f text;
begin
  foreach f in array array['keep_studio_closed_mark()', 'refuse_member_of_closed_studio()', 'refuse_new_work_in_closed_studio()'] loop
    execute 'revoke all on function public.' || f || ' from public, anon, authenticated, service_role';
  end loop;
  foreach f in array array['hone_studio_impact(uuid)', 'closed_studio_of_person(uuid)', 'close_studio_access(uuid, text, text, text, uuid, text)', 'reopen_studio_access(uuid, text, uuid, text)',
    'remove_studio_member_by_hone(uuid, text, uuid, text, uuid, text)', 'request_studio_deletion(uuid, text, date, text, uuid, text)',
    'decide_studio_deletion(uuid, text, text, uuid, text)', 'ask_billing_pause(uuid, text, boolean, text, uuid, text)',
    'settle_billing_pause(uuid, text, text, uuid, text)', 'keep_hone_sample_state(text, text, jsonb)'] loop
    execute 'revoke all on function public.' || f || ' from public, anon, authenticated';
    execute 'grant execute on function public.' || f || ' to service_role';
  end loop;
end $$;
commit;
