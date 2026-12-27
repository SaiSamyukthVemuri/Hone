-- ORDER: apply this BEFORE the application change ships
-- 0599: the commercial agreement of a NEW studio, the operator's drafts, and one outbox row for each invitation email.
-- New objects only. No existing function, table or row changes, and no existing studio gets a row: a studio without an
-- agreement keeps exactly what it has today. The rules on seats and on the end of free access are 0600.
-- Hone's price to a studio is not the studio's own money. Its columns are therefore not in the money list of 0214 and
-- 0570 (tables that prove which currency a studio charges in), and are not named like the columns that list looks for.
-- Rollback: supabase/rollbacks/0599_studio_agreements.down.sql, only while no agreement exists.
-- Proved in tests/db/studio-agreements-0599.db.test.ts.
begin;
set local lock_timeout = '5s';

do $$
declare
  f text;
begin
  foreach f in array array[
    'public.set_studio_payment_jurisdiction(uuid,text,text,text,text,boolean,text)',
    'public.hone_admin_invite_studio_owner(uuid,text,text,boolean)', 'public.hone_owner_signup_state(text)',
    'public.hone_lock_owner_signup(text)', 'public.hone_sync_included_desk(uuid,text)', 'public.front_desk_seat_limit(uuid)',
    'public.admin_accept_pending_invitation(uuid,uuid)', 'public.platform_rollout_check_actor(uuid,text)',
    'public.current_terms_version()', 'public.current_privacy_version()'] loop
    if to_regprocedure(f) is null then
      raise exception '0599 needs %', f using errcode = '23514';
    end if;
  end loop;
  if to_regclass('public.hone_studio_agreements') is not null then
    raise exception '0599 is already applied' using errcode = '23514';
  end if;
end $$;

create table public.hone_studio_drafts (
  id               uuid primary key,
  revision         integer not null default 1 check (revision > 0),
  form             jsonb not null check (jsonb_typeof(form) = 'object' and octet_length(form::text) <= 16384),
  status           text not null default 'open' check (status in ('open', 'created', 'discarded')),
  studio_id        uuid unique references public.studios (id) on delete restrict,
  created_by       uuid not null,
  created_by_email text not null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint hone_studio_drafts_created check ((status = 'created') = (studio_id is not null))
);
create index hone_studio_drafts_open on public.hone_studio_drafts (updated_at desc) where status = 'open';

create table public.hone_studio_accounts (
  studio_id          uuid primary key references public.studios (id) on delete restrict,
  owner_first_name   text not null check (char_length(btrim(owner_first_name)) between 1 and 80),
  owner_last_name    text not null check (char_length(btrim(owner_last_name)) between 1 and 80),
  owner_phone        text check (char_length(owner_phone) between 5 and 40),
  business_country   text not null check (business_country in ('US', 'CA')),
  region             text not null check (region ~ '^[A-Z]{2}$'),
  expected_go_live   date,
  acquisition_source text check (char_length(acquisition_source) between 1 and 200),
  internal_notes     text check (char_length(internal_notes) between 1 and 4000),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

create table public.hone_studio_agreements (
  id                 uuid primary key default gen_random_uuid(),
  studio_id          uuid not null references public.studios (id) on delete restrict,
  version            integer not null check (version > 0),
  previous_id        uuid references public.hone_studio_agreements (id) on delete restrict,
  state              text not null check (state in ('draft', 'sent', 'accepted', 'superseded', 'ended')),
  plan               text not null check (plan in ('solo', 'studio')),
  practitioner_limit integer not null check (practitioner_limit between 1 and 50),
  receptionist_limit integer not null check (receptionist_limit between 0 and 50),
  arrangement        text not null check (arrangement in ('complimentary', 'grandfathered', 'internal', 'free_until')),
  free_through       date,
  free_ends_at       timestamptz,
  grace_days         integer not null default 7 check (grace_days between 0 and 60),
  list_price_minor   integer not null check (list_price_minor > 0),
  price_currency     text not null default 'usd' check (price_currency = 'usd'),
  statement          jsonb not null check (jsonb_typeof(statement) = 'object' and octet_length(statement::text) <= 16384),
  text_version       text not null check (char_length(text_version) between 1 and 40),
  basis              text check (basis in ('owner_accepted', 'improved_by_hone')),
  sent_at            timestamptz,
  accepted_at        timestamptz,
  accepted_by        uuid,
  accepted_email     text,
  terms_version      text,
  privacy_version    text,
  closed_at          timestamptz,
  reason             text check (char_length(btrim(reason)) between 1 and 500),
  created_by         uuid not null,
  created_by_email   text not null,
  created_at         timestamptz not null default now(),
  constraint hone_studio_agreements_version unique (studio_id, version),
  constraint hone_studio_agreements_free_until check (
    (arrangement = 'free_until') = (free_through is not null) and (free_through is null) = (free_ends_at is null)),
  constraint hone_studio_agreements_sent check (state <> 'sent' or sent_at is not null),
  constraint hone_studio_agreements_accepted check (
    (accepted_at is null) = (basis is null)
    and (state <> 'accepted' or accepted_at is not null)
    and (state not in ('draft', 'sent') or accepted_at is null)
    and (state in ('superseded', 'ended')) = (closed_at is not null)
    and case basis
      when 'owner_accepted' then accepted_by is not null and accepted_email is not null
        and terms_version is not null and privacy_version is not null and sent_at is not null
      when 'improved_by_hone' then accepted_by is null and previous_id is not null and reason is not null
      else accepted_by is null end)
);
create unique index hone_studio_agreements_in_force on public.hone_studio_agreements (studio_id) where state = 'accepted';
create unique index hone_studio_agreements_open on public.hone_studio_agreements (studio_id) where state in ('draft', 'sent');

create function public.hone_studio_agreements_guard() returns trigger
language plpgsql set search_path = pg_catalog, pg_temp as $$
declare
  progress constant text[] := array['state', 'basis', 'sent_at', 'accepted_at', 'accepted_by', 'accepted_email',
    'terms_version', 'privacy_version', 'closed_at'];
begin
  if tg_op = 'DELETE' then
    raise exception 'hone_studio_agreements: an agreement is never deleted' using errcode = '23514';
  end if;
  if to_jsonb(new) - progress is distinct from to_jsonb(old) - progress then
    raise exception 'hone_studio_agreements: the terms of a version never change' using errcode = '23514';
  end if;
  if old.accepted_at is not null and (new.accepted_at, new.accepted_by, new.accepted_email, new.terms_version,
      new.privacy_version, new.basis, new.sent_at) is distinct from (old.accepted_at, old.accepted_by, old.accepted_email,
      old.terms_version, old.privacy_version, old.basis, old.sent_at) then
    raise exception 'hone_studio_agreements: an acceptance never changes' using errcode = '23514';
  end if;
  if new.state is distinct from old.state and (old.state || '>' || new.state) not in (
      'draft>sent', 'draft>superseded', 'sent>accepted', 'sent>superseded', 'accepted>superseded', 'accepted>ended') then
    raise exception 'hone_studio_agreements: % cannot become %', old.state, new.state using errcode = '23514';
  end if;
  return new;
end $$;
create trigger hone_studio_agreements_guard before update or delete on public.hone_studio_agreements
  for each row execute function public.hone_studio_agreements_guard();

create table public.hone_studio_messages (
  id               uuid primary key default gen_random_uuid(),
  studio_id        uuid not null references public.studios (id) on delete restrict,
  agreement_id     uuid references public.hone_studio_agreements (id) on delete restrict,
  kind             text not null check (kind in ('invitation', 'access_ending')),
  recipient        text not null check (recipient ~ '^[^@[:space:]]+@[^@[:space:]]+$'),
  payload          jsonb not null check (
    jsonb_typeof(payload) = 'object' and octet_length(payload::text) <= 131072
    and payload ?& array['from', 'to', 'subject', 'html', 'text'] and lower(payload->>'to') = lower(recipient)),
  state            text not null default 'pending' check (
    state in ('pending', 'sending', 'sent', 'delivered', 'failed', 'bounced', 'uncertain')),
  attempts         integer not null default 0 check (attempts >= 0),
  next_attempt_at  timestamptz not null default now(),
  lease            uuid,
  lease_until      timestamptz,
  first_attempt_at timestamptz,
  last_attempt_at  timestamptz,
  settled_at       timestamptz,
  provider_id      text,
  error_code       text check (char_length(error_code) <= 100),
  created_by       uuid not null,
  created_by_email text not null,
  created_at       timestamptz not null default clock_timestamp(),
  constraint hone_studio_messages_lease check ((state = 'sending') = (lease is not null and lease_until is not null)),
  constraint hone_studio_messages_agreement check ((kind = 'invitation') = (agreement_id is not null))
);
create index hone_studio_messages_studio on public.hone_studio_messages (studio_id, created_at desc);
create index hone_studio_messages_due on public.hone_studio_messages (next_attempt_at) where state in ('pending', 'sending');

create function public.hone_studio_messages_guard() returns trigger
language plpgsql set search_path = pg_catalog, pg_temp as $$
declare
  progress constant text[] := array['state', 'attempts', 'next_attempt_at', 'lease', 'lease_until', 'first_attempt_at',
    'last_attempt_at', 'settled_at', 'provider_id', 'error_code'];
begin
  if tg_op = 'DELETE' then
    raise exception 'hone_studio_messages: a message is never deleted' using errcode = '23514';
  end if;
  if to_jsonb(new) - progress is distinct from to_jsonb(old) - progress then
    raise exception 'hone_studio_messages: a queued message never changes' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger hone_studio_messages_guard before update or delete on public.hone_studio_messages
  for each row execute function public.hone_studio_messages_guard();

-- The end of a studio's complimentary access. An operator starts it, one studio at a time. It counts only while its
-- notice was sent at least 90 days before the end (hone_access_ending below). No migration and no job writes a row here.
create table public.hone_access_endings (
  id                 uuid primary key default gen_random_uuid(),
  studio_id          uuid not null references public.studios (id) on delete restrict,
  last_day           date not null,
  ends_at            timestamptz not null,
  message_id         uuid not null unique references public.hone_studio_messages (id) on delete restrict,
  reason             text not null check (char_length(btrim(reason)) between 1 and 500),
  created_by         uuid not null,
  created_by_email   text not null,
  created_at         timestamptz not null default now(),
  withdrawn_at       timestamptz,
  withdrawn_by       uuid,
  withdrawn_by_email text,
  withdrawn_reason   text check (char_length(btrim(withdrawn_reason)) between 1 and 500),
  constraint hone_access_endings_withdrawn check ((withdrawn_at is null) = (withdrawn_by is null)
    and (withdrawn_at is null) = (withdrawn_by_email is null) and (withdrawn_at is null) = (withdrawn_reason is null))
);
create unique index hone_access_endings_open on public.hone_access_endings (studio_id) where withdrawn_at is null;

create function public.hone_access_endings_guard() returns trigger
language plpgsql set search_path = pg_catalog, pg_temp as $$
declare
  progress constant text[] := array['message_id', 'withdrawn_at', 'withdrawn_by', 'withdrawn_by_email', 'withdrawn_reason'];
begin
  if tg_op = 'DELETE' then
    raise exception 'hone_access_endings: an end is withdrawn, never deleted' using errcode = '23514';
  end if;
  if old.withdrawn_at is not null or to_jsonb(new) - progress is distinct from to_jsonb(old) - progress then
    raise exception 'hone_access_endings: the date of an end never changes' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger hone_access_endings_guard before update or delete on public.hone_access_endings
  for each row execute function public.hone_access_endings_guard();

-- Internal helpers. No role may call them.
create function public.hone_commercial_audit(p_actor uuid, p_actor_email text, p_studio uuid, p_target_type text,
  p_target text, p_action text, p_metadata jsonb) returns void
language sql security definer set search_path = '' as $$
  insert into public.admin_action_events(actor_user_id, actor_email, actor_role, studio_id, target_type, target_id, action,
    outcome, source, metadata)
  values (p_actor, p_actor_email, 'admin', p_studio, p_target_type, p_target, p_action, 'succeeded', 'admin',
    coalesce(p_metadata, '{}'::jsonb));
$$;

-- True while the studio's subscription runs. A canceled one is not paying, although its purchase stays 'paid'.
create function public.hone_studio_pays(p_studio uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.hone_signup_attempts a
    where a.studio_id = p_studio and a.state = 'paid' and a.canceled_at is null);
$$;

-- True while the subscription, running or canceled, decides what the studio may do. Free access that Hone gave after the
-- cancellation decides instead, until the owner restarts the subscription.
create function public.hone_subscription_decides(p_studio uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.hone_signup_attempts a
    where a.studio_id = p_studio and a.state = 'paid' and (a.canceled_at is null or not exists (
      select 1 from public.hone_studio_agreements g
       where g.studio_id = p_studio and g.state = 'accepted' and g.accepted_at > a.canceled_at)));
$$;

-- The subscription of each studio that follows one, with the moment it was canceled. The server may not read the billing
-- record itself.
create function public.hone_studio_subscriptions(p_studio uuid default null)
returns table (studio_id uuid, plan text, canceled_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select a.studio_id, a.plan, a.canceled_at from public.hone_signup_attempts a
   where a.state = 'paid' and a.studio_id is not null and (p_studio is null or a.studio_id = p_studio)
     and public.hone_subscription_decides(a.studio_id);
$$;

-- The end of complimentary access that counts: not withdrawn, its notice sent at least 90 days before it, and no
-- subscription decides. A notice that is waiting, failed, bounced, uncertain or was sent too late ends nothing.
create function public.hone_access_ending(p_studio uuid) returns table (last_day date, ends_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select e.last_day, e.ends_at from public.hone_access_endings e join public.hone_studio_messages m on m.id = e.message_id
   where e.studio_id = p_studio and e.withdrawn_at is null and m.state in ('sent', 'delivered')
     and m.settled_at + interval '90 days' <= e.ends_at and not public.hone_subscription_decides(p_studio);
$$;

-- When new bookings and new charts stop for a studio without a subscription: its agreed free time and the days of grace,
-- or the end of its complimentary access. Null: never.
-- The days of grace are days of the studio's own calendar, so a clock change inside them takes no hour away. PostgreSQL
-- with old zone rules can put midnight one hour late in British Columbia, Alberta and Manitoba (HON-268). The studio then
-- stops one hour after midnight, never before it, and every day an owner reads comes from free_through, not from here.
create function public.hone_free_access_stops_at(p_studio uuid) returns timestamptz
language sql stable security definer set search_path = '' as $$
  select least(
    (select (a.free_ends_at at time zone s.timezone + make_interval(days => a.grace_days)) at time zone s.timezone
       from public.hone_studio_agreements a join public.studios s on s.id = a.studio_id
      where a.studio_id = p_studio and a.state = 'accepted' and a.arrangement = 'free_until'
        and not public.hone_subscription_decides(p_studio)),
    (select e.ends_at from public.hone_access_ending(p_studio) e));
$$;

-- The mail provider remembers a key for 24 hours. Inside that time an uncertain message goes again under its own key, so
-- nobody can get it twice.
create function public.hone_requeue_message(p_message uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  update public.hone_studio_messages set state = 'pending', lease = null, lease_until = null, next_attempt_at = now(),
    settled_at = null, error_code = null
   where id = p_message and state in ('uncertain', 'sending') and first_attempt_at > now() - interval '23 hours';
  return found;
end $$;

create function public.hone_add_agreement(p_studio uuid, p_terms jsonb, p_previous uuid, p_state text, p_basis text,
  p_reason text, p_actor uuid, p_actor_email text) returns public.hone_studio_agreements
language plpgsql security definer set search_path = '' as $$
declare
  a public.hone_studio_agreements;
  tz text;
  through date := (p_terms->>'free_through')::date;
begin
  select s.timezone into strict tz from public.studios s where s.id = p_studio;
  if through is not null and through < (now() at time zone tz)::date then
    raise exception using errcode = 'HN012', message = 'free_through_past';
  end if;
  insert into public.hone_studio_agreements(studio_id, version, previous_id, state, plan, practitioner_limit,
    receptionist_limit, arrangement, free_through, free_ends_at, grace_days, list_price_minor, statement, text_version,
    basis, accepted_at, reason, created_by, created_by_email)
  values (p_studio,
    (select coalesce(max(v.version), 0) + 1 from public.hone_studio_agreements v where v.studio_id = p_studio),
    p_previous, p_state, p_terms->>'plan', (p_terms->>'practitioner_limit')::integer,
    (p_terms->>'receptionist_limit')::integer, p_terms->>'arrangement', through,
    -- The last free day counts in full, by the studio's own clock.
    (through + 1)::timestamp at time zone tz,
    coalesce((p_terms->>'grace_days')::integer, 7), (p_terms->>'list_price_minor')::integer, p_terms->'statement',
    p_terms->>'text_version', p_basis, case when p_basis is not null then now() end, p_reason, p_actor, p_actor_email)
  returning * into a;
  return a;
end $$;

-- The receptionists an agreement includes, on top of what the studio already has. Uses 0390's seat grants.
create function public.hone_apply_agreement_desk(p_agreement public.hone_studio_agreements, p_actor_email text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  missing integer;
begin
  if p_agreement.receptionist_limit = 0 then return; end if;
  perform pg_advisory_xact_lock(hashtextextended('hone:front-desk-seats:' || p_agreement.studio_id::text, 0));
  if p_agreement.plan = 'studio' then
    perform public.hone_sync_included_desk(p_agreement.studio_id, 'studio');
  end if;
  missing := p_agreement.receptionist_limit - public.front_desk_seat_limit(p_agreement.studio_id);
  if missing > 0 then
    insert into public.studio_front_desk_seats(studio_id, seats, source, reason, granted_by_admin)
    values (p_agreement.studio_id, missing, 'custom_agreed', 'Agreement version ' || p_agreement.version, p_actor_email);
  end if;
end $$;

-- Invites the owner to an open agreement and queues the message, in the caller's transaction. The caller holds the
-- agreement's row. Returns the message id, or null when this owner needs the second-studio confirmation.
-- True while this address can still pay an ordinary Checkout. Such a payment binds to the studio its owner is invited to
-- (0481), so nothing is created or offered until it has ended: 31 minutes, and four more for the payment to arrive. The
-- account row is locked against the signup claim, so neither can start unseen beside the other.
create function public.hone_checkout_open(p_email text) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from auth.users u where lower(u.email) = lower(btrim(p_email)) for no key update;
  return exists (select 1 from public.hone_signup_attempts a where lower(a.owner_email) = lower(btrim(p_email))
    and a.intent = 'first' and a.state = 'open' and a.held_at is null and a.last_activity_at > now() - interval '35 minutes');
end $$;

create function public.hone_offer_to_owner(p_agreement uuid, p_message jsonb, p_second_studio boolean, p_actor uuid,
  p_actor_email text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  a public.hone_studio_agreements;
  address text;
  owner_name text;
  message uuid;
begin
  select * into strict a from public.hone_studio_agreements where id = p_agreement and state in ('draft', 'sent');
  select lower(btrim(s.owner_email)), btrim(c.owner_first_name) || ' ' || btrim(c.owner_last_name)
    into strict address, owner_name
    from public.studios s join public.hone_studio_accounts c on c.studio_id = s.id where s.id = a.studio_id;
  if lower(btrim(p_message->>'to')) is distinct from address then
    raise exception using errcode = 'HN012', message = 'recipient_is_not_the_owner';
  end if;
  if public.hone_checkout_open(address) then
    raise exception using errcode = 'HN011', message = 'checkout_open';
  end if;
  update public.pending_invitations set status = 'revoked'
   where studio_id = a.studio_id and role = 'owner' and status = 'pending' and lower(email) <> address;
  update public.pending_invitations set status = 'expired'
   where studio_id = a.studio_id and role = 'owner' and status = 'pending' and expires_at <= now();
  update public.pending_invitations set expires_at = now() + interval '14 days'
   where studio_id = a.studio_id and role = 'owner' and status = 'pending';
  if not found then
    case public.hone_admin_invite_studio_owner(a.studio_id, address, owner_name, p_second_studio)
      when 'invited' then null;
      when 'needs_confirmation' then return null;
      else raise exception using errcode = 'HN012', message = 'owner_not_invited';
    end case;
  end if;
  update public.hone_studio_agreements set state = 'sent', sent_at = now() where id = a.id and state = 'draft';
  insert into public.hone_studio_messages(studio_id, agreement_id, kind, recipient, payload, created_by, created_by_email)
  values (a.studio_id, a.id, 'invitation', address, p_message, p_actor, p_actor_email) returning id into message;
  perform public.hone_commercial_audit(p_actor, p_actor_email, a.studio_id, 'studio_agreement', a.id::text,
    'studio_invitation_queued', jsonb_build_object('version', a.version, 'message', message));
  return message;
end $$;

-- The operator's commands. Every one names the operator and writes its own audit row.
create function public.save_studio_draft(p_draft uuid, p_revision integer, p_form jsonb, p_actor uuid, p_actor_email text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  d public.hone_studio_drafts;
begin
  perform public.platform_rollout_check_actor(p_actor, p_actor_email);
  if p_revision = 0 then
    insert into public.hone_studio_drafts(id, form, created_by, created_by_email)
    values (p_draft, p_form, p_actor, p_actor_email) on conflict (id) do nothing returning * into d;
    if found then
      perform public.hone_commercial_audit(p_actor, p_actor_email, null, 'studio_draft', d.id::text, 'studio_draft_saved',
        jsonb_build_object('revision', 1));
      return jsonb_build_object('status', 'saved', 'revision', 1);
    end if;
  end if;
  select * into d from public.hone_studio_drafts where id = p_draft for update;
  if not found then return jsonb_build_object('status', 'missing'); end if;
  if d.status <> 'open' then return jsonb_build_object('status', d.status, 'studio_id', d.studio_id); end if;
  if d.revision <> p_revision then return jsonb_build_object('status', 'changed'); end if;
  update public.hone_studio_drafts set form = p_form, revision = revision + 1, updated_at = now() where id = p_draft;
  perform public.hone_commercial_audit(p_actor, p_actor_email, null, 'studio_draft', d.id::text, 'studio_draft_saved',
    jsonb_build_object('revision', p_revision + 1));
  return jsonb_build_object('status', 'saved', 'revision', p_revision + 1);
end $$;

create function public.discard_studio_draft(p_draft uuid, p_actor uuid, p_actor_email text) returns text
language plpgsql security definer set search_path = '' as $$
begin
  perform public.platform_rollout_check_actor(p_actor, p_actor_email);
  update public.hone_studio_drafts set status = 'discarded', updated_at = now() where id = p_draft and status = 'open';
  if not found then return 'not_open'; end if;
  perform public.hone_commercial_audit(p_actor, p_actor_email, null, 'studio_draft', p_draft::text, 'studio_draft_discarded', null);
  return 'discarded';
end $$;

-- Studio, country, agreement and, when asked, the invitation and its message: all of it or nothing.
create function public.create_studio_from_draft(p_draft uuid, p_revision integer, p_studio uuid, p_form jsonb,
  p_details jsonb, p_terms jsonb, p_message jsonb, p_second_studio boolean, p_actor uuid, p_actor_email text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  d public.hone_studio_drafts;
  a public.hone_studio_agreements;
  address text := lower(btrim(coalesce(p_details->>'owner_email', '')));
  country text := p_details->>'business_country';
  owner_state jsonb;
  settled text;
  message uuid;
begin
  perform public.platform_rollout_check_actor(p_actor, p_actor_email);
  insert into public.hone_studio_drafts(id, form, created_by, created_by_email)
  values (p_draft, p_form, p_actor, p_actor_email) on conflict (id) do nothing;
  if found then p_revision := 1; end if;
  select * into strict d from public.hone_studio_drafts where id = p_draft for update;
  if d.status = 'created' then return jsonb_build_object('status', 'already_created', 'studio_id', d.studio_id); end if;
  if d.status = 'discarded' then return jsonb_build_object('status', 'discarded'); end if;
  if d.revision <> p_revision then return jsonb_build_object('status', 'changed'); end if;

  begin
    if public.hone_checkout_open(address) then
      raise exception using errcode = 'HN011', message = 'checkout_open';
    end if;
    perform public.hone_lock_owner_signup(address);
    owner_state := public.hone_owner_signup_state(address);
    if not p_second_studio and ((owner_state->>'owned_studios')::integer > 0 or (owner_state->>'open_attempt')::boolean
        or (owner_state->>'held_attempt')::boolean or (owner_state->>'paid_attempt')::boolean) then
      raise exception using errcode = 'HN011', message = 'needs_confirmation';
    end if;
    if exists (select 1 from public.studios s where s.slug = p_details->>'slug') then
      raise exception using errcode = 'HN011', message = 'slug_taken';
    end if;
    insert into public.studios(id, name, owner_email, slug, timezone, address, onboarding_v2_enabled)
    values (p_studio, p_details->>'name', address, p_details->>'slug', p_details->>'timezone',
      nullif(btrim(p_details->>'address'), ''), coalesce((p_details->>'guided_setup')::boolean, true));
    select out_result into settled from public.set_studio_payment_jurisdiction(p_studio, country,
      case country when 'CA' then 'cad' when 'US' then 'usd' end, p_actor::text,
      'Set payment country and currency during admin studio creation', false,
      'Studio owner confirmed the business country and charge currency to the admin during onboarding');
    if settled is distinct from 'initialized' then
      raise exception using errcode = 'HN012', message = 'country_not_set';
    end if;
    insert into public.studio_onboarding(studio_id, completed_steps) values (p_studio, array['timezone'])
      on conflict (studio_id) do nothing;
    insert into public.hone_studio_accounts(studio_id, owner_first_name, owner_last_name, owner_phone, business_country,
      region, expected_go_live, acquisition_source, internal_notes)
    values (p_studio, p_details->>'owner_first_name', p_details->>'owner_last_name', nullif(p_details->>'owner_phone', ''),
      country, p_details->>'region', (p_details->>'expected_go_live')::date, nullif(p_details->>'acquisition_source', ''),
      nullif(p_details->>'internal_notes', ''));
    a := public.hone_add_agreement(p_studio, p_terms, null, 'draft', null, null, p_actor, p_actor_email);
    perform public.hone_commercial_audit(p_actor, p_actor_email, p_studio, 'studio', p_studio::text, 'studio_created',
      jsonb_build_object('plan', a.plan, 'arrangement', a.arrangement, 'version', a.version, 'payment_country', country,
        'second_studio', p_second_studio, 'invited', p_message is not null));
    if p_message is not null then
      message := public.hone_offer_to_owner(a.id, p_message, p_second_studio, p_actor, p_actor_email);
      if message is null then raise exception using errcode = 'HN011', message = 'needs_confirmation'; end if;
    end if;
    update public.hone_studio_drafts set form = p_form, status = 'created', studio_id = p_studio, updated_at = now()
     where id = p_draft;
  exception when sqlstate 'HN011' then
    -- Refusals undo everything above and keep the draft as it was.
    return jsonb_build_object('status', sqlerrm, 'revision', d.revision);
  end;
  return jsonb_build_object('status', 'created', 'studio_id', p_studio, 'agreement_id', a.id, 'message_id', message);
end $$;

-- Other terms or another owner address before the owner accepted: a new version, and the old invitation stops working.
create function public.revise_studio_offer(p_studio uuid, p_base uuid, p_details jsonb, p_terms jsonb, p_message jsonb,
  p_second_studio boolean, p_reason text, p_actor uuid, p_actor_email text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  base public.hone_studio_agreements;
  a public.hone_studio_agreements;
  message uuid;
begin
  perform public.platform_rollout_check_actor(p_actor, p_actor_email);
  select * into base from public.hone_studio_agreements
   where studio_id = p_studio and state in ('draft', 'sent') for update;
  if not found or base.id <> p_base then return jsonb_build_object('status', 'changed'); end if;
  if exists (select 1 from public.practitioners p where p.studio_id = p_studio and p.role = 'owner' and p.active) then
    return jsonb_build_object('status', 'has_owner');
  end if;
  begin
    update public.hone_studio_agreements set state = 'superseded', closed_at = now() where id = base.id;
    update public.pending_invitations set status = 'revoked'
     where studio_id = p_studio and role = 'owner' and status = 'pending';
    update public.hone_studio_messages set state = 'failed', error_code = 'replaced', settled_at = now()
     where studio_id = p_studio and state = 'pending';
    update public.studios set owner_email = lower(btrim(p_details->>'owner_email')) where id = p_studio;
    update public.hone_studio_accounts set owner_first_name = p_details->>'owner_first_name',
      owner_last_name = p_details->>'owner_last_name', owner_phone = nullif(p_details->>'owner_phone', ''),
      expected_go_live = (p_details->>'expected_go_live')::date,
      acquisition_source = nullif(p_details->>'acquisition_source', ''),
      internal_notes = nullif(p_details->>'internal_notes', ''), updated_at = now()
     where studio_id = p_studio;
    a := public.hone_add_agreement(p_studio, p_terms, base.id, 'draft', null, p_reason, p_actor, p_actor_email);
    perform public.hone_commercial_audit(p_actor, p_actor_email, p_studio, 'studio_agreement', a.id::text,
      'studio_agreement_revised', jsonb_build_object('version', a.version, 'plan', a.plan, 'arrangement', a.arrangement));
    if p_message is not null then
      message := public.hone_offer_to_owner(a.id, p_message, p_second_studio, p_actor, p_actor_email);
      if message is null then raise exception using errcode = 'HN011', message = 'needs_confirmation'; end if;
    end if;
  exception when sqlstate 'HN011' then
    return jsonb_build_object('status', sqlerrm);
  end;
  return jsonb_build_object('status', 'revised', 'agreement_id', a.id, 'message_id', message);
end $$;

-- p_after_message is the newest message the operator saw, so a second click or an old tab sends nothing.
create function public.send_studio_offer(p_studio uuid, p_agreement uuid, p_after_message uuid, p_message jsonb,
  p_second_studio boolean, p_actor uuid, p_actor_email text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  a public.hone_studio_agreements;
  newest public.hone_studio_messages;
  message uuid;
  again boolean := false;
begin
  perform public.platform_rollout_check_actor(p_actor, p_actor_email);
  select * into a from public.hone_studio_agreements
   where studio_id = p_studio and state in ('draft', 'sent') for update;
  if not found or a.id <> p_agreement then return jsonb_build_object('status', 'changed'); end if;
  select * into newest from public.hone_studio_messages where studio_id = p_studio and kind = 'invitation'
   order by created_at desc, id desc limit 1 for update;
  if newest.id is distinct from p_after_message then return jsonb_build_object('status', 'changed'); end if;
  if newest.state = 'pending' or (newest.state = 'sending' and newest.lease_until > now()) then
    return jsonb_build_object('status', 'in_progress');
  end if;
  if newest.agreement_id = a.id
     and exists (select 1 from public.pending_invitations i where i.studio_id = p_studio and i.role = 'owner'
       and i.status = 'pending' and i.expires_at > now() and lower(i.email) = lower(newest.recipient)) then
    again := public.hone_requeue_message(newest.id);
  end if;
  if again then
    perform public.hone_commercial_audit(p_actor, p_actor_email, p_studio, 'studio_agreement', a.id::text,
      'studio_invitation_retried', jsonb_build_object('version', a.version, 'message', newest.id));
    return jsonb_build_object('status', 'queued', 'message_id', newest.id);
  end if;
  begin
    message := public.hone_offer_to_owner(a.id, p_message, p_second_studio, p_actor, p_actor_email);
  exception when sqlstate 'HN011' then
    return jsonb_build_object('status', sqlerrm);
  end;
  if message is null then return jsonb_build_object('status', 'needs_confirmation'); end if;
  return jsonb_build_object('status', 'queued', 'message_id', message);
end $$;

create function public.withdraw_studio_invitation(p_studio uuid, p_agreement uuid, p_actor uuid, p_actor_email text)
returns text language plpgsql security definer set search_path = '' as $$
declare
  a public.hone_studio_agreements;
begin
  perform public.platform_rollout_check_actor(p_actor, p_actor_email);
  select * into a from public.hone_studio_agreements where studio_id = p_studio and state = 'sent' for update;
  if not found or a.id <> p_agreement then return 'changed'; end if;
  update public.hone_studio_messages set state = 'failed', error_code = 'withdrawn', settled_at = now()
   where studio_id = p_studio and state = 'pending' and kind = 'invitation';
  update public.pending_invitations set status = 'revoked'
   where studio_id = p_studio and role = 'owner' and status = 'pending';
  if not found then return 'not_open'; end if;
  perform public.hone_commercial_audit(p_actor, p_actor_email, p_studio, 'studio_agreement', a.id::text,
    'studio_invitation_withdrawn', jsonb_build_object('version', a.version));
  return 'withdrawn';
end $$;

-- Longer free access, or complimentary for good. Nothing here can shorten, charge or take a seat away.
create function public.extend_free_access(p_studio uuid, p_base uuid, p_terms jsonb, p_reason text, p_actor uuid,
  p_actor_email text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  base public.hone_studio_agreements;
  a public.hone_studio_agreements;
begin
  perform public.platform_rollout_check_actor(p_actor, p_actor_email);
  select * into base from public.hone_studio_agreements where studio_id = p_studio and state = 'accepted' for update;
  if not found or base.id <> p_base then return jsonb_build_object('status', 'changed'); end if;
  if base.arrangement <> 'free_until' or public.hone_studio_pays(p_studio) then
    return jsonb_build_object('status', 'not_free_until');
  end if;
  begin
    update public.hone_studio_agreements set state = 'superseded', closed_at = now() where id = base.id;
    a := public.hone_add_agreement(p_studio, p_terms, base.id, 'accepted', 'improved_by_hone', p_reason, p_actor, p_actor_email);
    if a.plan <> base.plan or a.practitioner_limit < base.practitioner_limit or a.receptionist_limit < base.receptionist_limit
       or a.arrangement not in ('free_until', 'complimentary')
       or (a.arrangement = 'free_until' and (a.free_ends_at <= base.free_ends_at or a.grace_days < base.grace_days)) then
      raise exception using errcode = 'HN011', message = 'not_better';
    end if;
    perform public.hone_apply_agreement_desk(a, p_actor_email);
    perform public.hone_commercial_audit(p_actor, p_actor_email, p_studio, 'studio_agreement', a.id::text,
      'studio_free_access_extended', jsonb_build_object('version', a.version, 'arrangement', a.arrangement,
        'free_through_before', base.free_through, 'free_through_after', a.free_through, 'reason', p_reason));
  exception when sqlstate 'HN011' then
    return jsonb_build_object('status', sqlerrm);
  end;
  return jsonb_build_object('status', 'extended', 'agreement_id', a.id);
end $$;

-- The outbox. A send that never answered becomes uncertain and is never repeated without an operator.
-- Ends complimentary access: a studio from before agreements, or one whose agreement says complimentary. Refused for an
-- internal or grandfathered studio, for agreed free time (it has its own end) and for a studio that pays.
create function public.start_access_ending(p_studio uuid, p_last_day date, p_message jsonb, p_reason text, p_actor uuid,
  p_actor_email text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  tz text;
  ending uuid;
  message uuid;
begin
  perform public.platform_rollout_check_actor(p_actor, p_actor_email);
  select s.timezone into tz from public.studios s where s.id = p_studio for no key update;
  if not found then return jsonb_build_object('status', 'changed'); end if;
  if public.hone_studio_pays(p_studio) then return jsonb_build_object('status', 'pays'); end if;
  -- A canceled subscription has stopped the studio already, so there is no complimentary access to end.
  if public.hone_subscription_decides(p_studio) or exists (select 1 from public.hone_studio_agreements a where a.studio_id = p_studio
      and (a.state = 'accepted' and a.arrangement <> 'complimentary' or a.state in ('draft', 'sent'))) then
    return jsonb_build_object('status', 'not_complimentary');
  end if;
  if exists (select 1 from public.hone_access_endings e where e.studio_id = p_studio and e.withdrawn_at is null) then
    return jsonb_build_object('status', 'already_ending');
  end if;
  -- 91 days, so a notice that leaves a little later still gives the owner 90.
  if p_last_day is null or p_last_day < (now() at time zone tz)::date + 91 then
    return jsonb_build_object('status', 'too_soon');
  end if;
  if not exists (select 1 from public.practitioners p join auth.users u on u.id = p.user_id
      where p.studio_id = p_studio and p.role = 'owner' and p.active and u.email_confirmed_at is not null
        and lower(u.email) = lower(p_message->>'to')) then
    return jsonb_build_object('status', 'not_owner');
  end if;
  insert into public.hone_studio_messages(studio_id, kind, recipient, payload, created_by, created_by_email)
    values (p_studio, 'access_ending', p_message->>'to', p_message, p_actor, p_actor_email) returning id into message;
  insert into public.hone_access_endings(studio_id, last_day, ends_at, message_id, reason, created_by, created_by_email)
    values (p_studio, p_last_day, (p_last_day + 1)::timestamp at time zone tz, message, p_reason, p_actor, p_actor_email)
    returning id into ending;
  perform public.hone_commercial_audit(p_actor, p_actor_email, p_studio, 'access_ending', ending::text,
    'studio_access_ending_started', jsonb_build_object('last_day', p_last_day, 'reason', p_reason));
  return jsonb_build_object('status', 'queued', 'ending_id', ending, 'message_id', message);
end $$;

-- Sends a notice again that did not arrive. p_after_message is the message the operator had on the screen.
create function public.resend_access_ending(p_ending uuid, p_after_message uuid, p_message jsonb, p_actor uuid,
  p_actor_email text) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  e public.hone_access_endings;
  m public.hone_studio_messages;
  message uuid;
  again boolean := false;
begin
  perform public.platform_rollout_check_actor(p_actor, p_actor_email);
  select * into e from public.hone_access_endings where id = p_ending and withdrawn_at is null for update;
  if not found or e.message_id is distinct from p_after_message then return jsonb_build_object('status', 'changed'); end if;
  if public.hone_studio_pays(e.studio_id) then return jsonb_build_object('status', 'pays'); end if;
  if public.hone_subscription_decides(e.studio_id) then return jsonb_build_object('status', 'not_complimentary'); end if;
  select * into strict m from public.hone_studio_messages where id = e.message_id for update;
  if m.state in ('sent', 'delivered') then return jsonb_build_object('status', 'already_sent'); end if;
  if now() + interval '90 days' > e.ends_at then return jsonb_build_object('status', 'too_late'); end if;
  if m.state = 'pending' or (m.state = 'sending' and m.lease_until > now()) then
    return jsonb_build_object('status', 'in_progress');
  end if;
  if not exists (select 1 from public.practitioners p join auth.users u on u.id = p.user_id
      where p.studio_id = e.studio_id and p.role = 'owner' and p.active and u.email_confirmed_at is not null
        and lower(u.email) = lower(p_message->>'to')) then
    return jsonb_build_object('status', 'not_owner');
  end if;
  if lower(m.recipient) = lower(p_message->>'to') then again := public.hone_requeue_message(m.id); end if;
  message := m.id;
  if not again then
    insert into public.hone_studio_messages(studio_id, kind, recipient, payload, created_by, created_by_email)
      values (e.studio_id, 'access_ending', p_message->>'to', p_message, p_actor, p_actor_email) returning id into message;
    update public.hone_access_endings set message_id = message where id = e.id;
  end if;
  perform public.hone_commercial_audit(p_actor, p_actor_email, e.studio_id, 'access_ending', e.id::text,
    'studio_access_ending_resent', jsonb_build_object('message', message));
  return jsonb_build_object('status', 'queued', 'message_id', message);
end $$;

-- Complimentary access goes on, also after it has already ended.
create function public.withdraw_access_ending(p_ending uuid, p_reason text, p_actor uuid, p_actor_email text)
returns text language plpgsql security definer set search_path = '' as $$
declare
  e public.hone_access_endings;
begin
  perform public.platform_rollout_check_actor(p_actor, p_actor_email);
  update public.hone_access_endings set withdrawn_at = now(), withdrawn_by = p_actor, withdrawn_by_email = p_actor_email,
    withdrawn_reason = p_reason where id = p_ending and withdrawn_at is null returning * into e;
  if not found then return 'changed'; end if;
  update public.hone_studio_messages set state = 'failed', error_code = 'withdrawn', settled_at = now()
   where id = e.message_id and state = 'pending';
  perform public.hone_commercial_audit(p_actor, p_actor_email, e.studio_id, 'access_ending', e.id::text,
    'studio_access_ending_withdrawn', jsonb_build_object('last_day', e.last_day, 'reason', p_reason));
  return 'withdrawn';
end $$;

create function public.claim_studio_message(p_message uuid default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  m public.hone_studio_messages;
begin
  update public.hone_studio_messages set state = 'uncertain', lease = null, lease_until = null, settled_at = now(),
    error_code = 'no_answer' where state = 'sending' and lease_until < now();
  -- A notice that was withdrawn, or that can no longer give the owner 90 days, never leaves.
  update public.hone_studio_messages w set state = 'failed', settled_at = now(), error_code = 'no_longer_valid'
   where w.state = 'pending' and w.kind = 'access_ending' and not exists (select 1 from public.hone_access_endings e
     where e.message_id = w.id and e.withdrawn_at is null and now() + interval '90 days' <= e.ends_at);
  select * into m from public.hone_studio_messages
   where state = 'pending' and (id = p_message or (p_message is null and next_attempt_at <= now()))
   order by next_attempt_at, created_at limit 1 for update skip locked;
  if not found then return null; end if;
  update public.hone_studio_messages set state = 'sending', lease = gen_random_uuid(), lease_until = now() + interval '5 minutes',
    attempts = attempts + 1, first_attempt_at = coalesce(first_attempt_at, now()), last_attempt_at = now()
   where id = m.id returning * into m;
  return jsonb_build_object('id', m.id, 'lease', m.lease, 'recipient', m.recipient, 'payload', m.payload);
end $$;

create function public.finish_studio_message(p_message uuid, p_lease uuid, p_outcome text, p_provider_id text, p_error text)
returns text language plpgsql security definer set search_path = '' as $$
declare
  m public.hone_studio_messages;
  next_state text;
begin
  if p_outcome is null or p_outcome not in ('sent', 'failed', 'uncertain', 'retry') then
    raise exception 'finish_studio_message: unknown outcome' using errcode = '22023';
  end if;
  select * into m from public.hone_studio_messages where id = p_message for update;
  if not found or m.state <> 'sending' or m.lease is distinct from p_lease then return null; end if;
  next_state := case when p_outcome = 'retry' then case when m.attempts >= 6 then 'failed' else 'pending' end else p_outcome end;
  update public.hone_studio_messages set state = next_state, lease = null, lease_until = null, provider_id = p_provider_id,
    error_code = left(p_error, 100), settled_at = case when next_state <> 'pending' then now() end,
    next_attempt_at = now() + interval '5 minutes' * m.attempts
   where id = m.id;
  return next_state;
end $$;

-- What the signed-in person was offered: only studios whose OWNER invitation names their own confirmed address. The terms
-- are returned only while the invitation can still be accepted.
create function public.my_studio_offers() returns jsonb
language sql stable security definer set search_path = '' as $$
  with me as (
    select u.id, lower(u.email) as email from auth.users u where u.id = auth.uid() and u.email_confirmed_at is not null
  ), latest as (
    select distinct on (i.studio_id) i.*, me.id as user_id from public.pending_invitations i join me on lower(i.email) = me.email
     where i.role = 'owner' and exists (select 1 from public.hone_studio_agreements g where g.studio_id = i.studio_id)
     order by i.studio_id, i.created_at desc, i.id desc
  )
  select coalesce(jsonb_agg(case when o.status = 'open' then o.head || o.terms else o.head end order by o.created_at), '[]'::jsonb)
  from (
    select l.created_at, s.status, jsonb_build_object('studio_id', l.studio_id, 'studio_name', st.name, 'status', s.status,
        'invitation_id', l.id) as head,
      jsonb_build_object('agreement_id', a.id, 'version', a.version, 'statement', a.statement, 'expires_at', l.expires_at) as terms
    from latest l join public.studios st on st.id = l.studio_id
    left join public.hone_studio_agreements a on a.studio_id = l.studio_id and a.state = 'sent'
    cross join lateral (select case
      when l.status = 'accepted' then 'accepted'
      when l.status = 'expired' or (l.status = 'pending' and l.expires_at <= now()) then 'expired'
      when l.status = 'revoked' or a.id is null then 'withdrawn'
      else 'open' end as status) s
  ) o;
$$;

-- p_agreement is the version the owner had on the screen. Any other version is refused.
create function public.accept_studio_offer(p_user uuid, p_agreement uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a public.hone_studio_agreements;
  v_email text;
  i public.pending_invitations;
  linked jsonb;
begin
  select lower(u.email) into v_email from auth.users u where u.id = p_user and u.email_confirmed_at is not null;
  if v_email is null then return jsonb_build_object('status', 'none'); end if;
  select * into a from public.hone_studio_agreements where id = p_agreement for update;
  if not found then return jsonb_build_object('status', 'none'); end if;
  select * into i from public.pending_invitations p where p.studio_id = a.studio_id and p.role = 'owner'
     and lower(p.email) = v_email order by p.created_at desc, p.id desc limit 1;
  if not found then return jsonb_build_object('status', 'none'); end if;
  if a.accepted_by = p_user then
    return jsonb_build_object('status', 'accepted', 'studio_id', a.studio_id, 'again', true);
  end if;
  if a.state <> 'sent' then return jsonb_build_object('status', 'changed'); end if;
  if i.status = 'revoked' then return jsonb_build_object('status', 'withdrawn'); end if;
  if i.status <> 'pending' or i.expires_at <= now() then return jsonb_build_object('status', 'expired'); end if;
  begin
    update public.hone_studio_agreements set state = 'superseded', closed_at = now()
     where studio_id = a.studio_id and state = 'accepted';
    update public.hone_studio_agreements set state = 'accepted', basis = 'owner_accepted', accepted_at = now(),
      accepted_by = p_user, accepted_email = v_email, terms_version = public.current_terms_version(),
      privacy_version = public.current_privacy_version() where id = a.id returning * into a;
    linked := public.admin_accept_pending_invitation(p_user, i.id);
    if linked->>'status' is null or linked->>'status' not in ('linked', 'already_linked') then
      raise exception using errcode = 'HN011', message = coalesce(linked->>'status', 'conflict');
    end if;
    perform public.hone_apply_agreement_desk(a, a.created_by_email);
    insert into public.admin_action_events(actor_user_id, actor_role, studio_id, target_type, target_id, action, outcome,
      source, metadata)
    values (p_user, 'owner', a.studio_id, 'studio_agreement', a.id::text, 'studio_agreement_accepted', 'succeeded', 'owner',
      jsonb_build_object('version', a.version, 'terms_version', a.terms_version, 'privacy_version', a.privacy_version));
  exception when sqlstate 'HN011' then
    return jsonb_build_object('status', sqlerrm);
  end;
  return jsonb_build_object('status', 'accepted', 'studio_id', a.studio_id, 'choose_studio', linked->'choose_studio');
end $$;

-- The owner's own agreement, with the seats in use. Null for a studio without one and while a subscription decides.
create function public.my_hone_agreement(p_studio uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('plan', a.plan, 'arrangement', a.arrangement, 'free_through', a.free_through,
    'free_ends_at', a.free_ends_at, 'new_work_stops_at', public.hone_free_access_stops_at(p_studio),
    'practitioner_limit', a.practitioner_limit,
    'practitioner_used', (select count(*) from public.practitioners p where p.studio_id = a.studio_id and p.active)
      + (select count(*) from public.pending_invitations i where i.studio_id = a.studio_id and i.status = 'pending'
         and i.role is distinct from 'receptionist' and i.expires_at > now()),
    'receptionist_limit', public.front_desk_seat_limit(a.studio_id),
    'receptionist_used', (select count(*) from public.studio_receptionists r where r.studio_id = a.studio_id and r.active)
      + (select count(*) from public.pending_invitations i where i.studio_id = a.studio_id and i.status = 'pending'
         and i.role = 'receptionist' and i.expires_at > now()))
  from public.hone_studio_agreements a
  where a.studio_id = p_studio and a.state = 'accepted' and not public.hone_subscription_decides(p_studio)
    and exists (select 1 from public.practitioners p where p.studio_id = p_studio and p.user_id = auth.uid()
      and p.role = 'owner' and p.active);
$$;

-- The owner's own notice. Null until it was sent, and while a subscription decides.
create function public.my_access_ending(p_studio uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('last_day', e.last_day, 'ends_at', e.ends_at) from public.hone_access_ending(p_studio) e
   where exists (select 1 from public.practitioners p where p.studio_id = p_studio and p.user_id = auth.uid()
     and p.role = 'owner' and p.active);
$$;

do $$
declare
  t text;
  f regprocedure;
begin
  foreach t in array array['hone_studio_drafts', 'hone_studio_accounts', 'hone_studio_agreements', 'hone_studio_messages',
      'hone_access_endings'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', t);
    execute format('grant select on public.%I to service_role', t);
  end loop;
  for f in select p.oid::regprocedure from pg_catalog.pg_proc p
    where p.pronamespace = 'public'::regnamespace and p.proname in ('hone_studio_agreements_guard', 'hone_studio_messages_guard',
      'hone_commercial_audit', 'hone_studio_pays', 'hone_subscription_decides', 'hone_studio_subscriptions', 'hone_add_agreement',
      'hone_apply_agreement_desk', 'hone_checkout_open', 'hone_offer_to_owner',
      'save_studio_draft', 'discard_studio_draft', 'create_studio_from_draft', 'revise_studio_offer', 'send_studio_offer',
      'withdraw_studio_invitation', 'extend_free_access', 'claim_studio_message', 'finish_studio_message', 'my_studio_offers',
      'accept_studio_offer', 'my_hone_agreement', 'hone_access_endings_guard', 'hone_access_ending', 'hone_free_access_stops_at',
      'hone_requeue_message', 'start_access_ending', 'resend_access_ending', 'withdraw_access_ending', 'my_access_ending') loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', f);
  end loop;
end $$;
grant execute on function public.save_studio_draft(uuid, integer, jsonb, uuid, text) to service_role;
grant execute on function public.discard_studio_draft(uuid, uuid, text) to service_role;
grant execute on function public.create_studio_from_draft(uuid, integer, uuid, jsonb, jsonb, jsonb, jsonb, boolean, uuid, text) to service_role;
grant execute on function public.revise_studio_offer(uuid, uuid, jsonb, jsonb, jsonb, boolean, text, uuid, text) to service_role;
grant execute on function public.send_studio_offer(uuid, uuid, uuid, jsonb, boolean, uuid, text) to service_role;
grant execute on function public.withdraw_studio_invitation(uuid, uuid, uuid, text) to service_role;
grant execute on function public.extend_free_access(uuid, uuid, jsonb, text, uuid, text) to service_role;
grant execute on function public.claim_studio_message(uuid) to service_role;
grant execute on function public.finish_studio_message(uuid, uuid, text, text, text) to service_role;
grant execute on function public.accept_studio_offer(uuid, uuid) to service_role;
grant execute on function public.hone_studio_subscriptions(uuid) to service_role;
grant execute on function public.my_studio_offers() to authenticated;
grant execute on function public.my_hone_agreement(uuid) to authenticated;
grant execute on function public.start_access_ending(uuid, date, jsonb, text, uuid, text) to service_role;
grant execute on function public.resend_access_ending(uuid, uuid, jsonb, uuid, text) to service_role;
grant execute on function public.withdraw_access_ending(uuid, text, uuid, text) to service_role;
grant execute on function public.my_access_ending(uuid) to authenticated;

comment on table public.hone_studio_agreements is
  '0599. What Hone and a studio agreed, one row for each version. Terms never change after insert. No row: the studio was there before agreements and keeps its access.';

commit;
