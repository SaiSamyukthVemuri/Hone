-- ORDER: apply this BEFORE the application change ships
-- 0607: the email that tells studio owners about new Terms and a new Privacy Policy, in the outbox of 0599.
-- It writes no row and sends nothing. An email is made only by queue_terms_notices, which an operator starts in Admin.
-- One person and one mailbox get one email for each version: two unique indexes refuse a second row for good, also when two
-- operators press at the same moment or the owner has changed the address since. jane+a@ and jane+b@ are one mailbox. Only a
-- row that was never sent and holds an old address or name gives way to a new one; it then says 'replaced'.
-- It adds one small table: who an operator leaves out, or includes although they accepted on or after the publish day. The choice belongs to the person and stays when the page is loaded
-- again and when the publish day moves, until an operator takes it back.
-- claim_studio_message is the one of 0599 with one change: the worker (no message named) never takes a terms_notice. No cron
-- and no deployment can therefore start or repeat one. Everything else in it is the same.
-- It needs 0599 only, so it can follow 0597 to 0604, before or after 0596. 0605 and 0606 belong to other work.
-- Rollback: supabase/rollbacks/0607_terms_notice.down.sql, only while no such email exists. It drops the choices.
-- Proved in tests/db/terms-notice-0607.db.test.ts.
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regclass('public.hone_studio_messages') is null
     or to_regprocedure('public.claim_studio_message(uuid)') is null
     or to_regprocedure('public.hone_commercial_audit(uuid,text,uuid,text,text,text,jsonb)') is null
     or to_regprocedure('public.platform_rollout_check_actor(uuid,text)') is null then
    raise exception '0607 needs 0599' using errcode = '23514';
  end if;
  if to_regprocedure('public.queue_terms_notices(text,jsonb,uuid,text)') is not null then
    raise exception '0607 is already applied' using errcode = '23514';
  end if;
end $$;

-- The mailbox behind an address: without upper case and without the part after a plus sign.
create function public.terms_notice_mailbox(p_email text) returns text
language sql immutable set search_path = '' as $$
  select regexp_replace(lower(btrim(p_email)), '^([^+@]+)\+[^@]*@', '\1@');
$$;

alter table public.hone_studio_messages add column terms_version text;
alter table public.hone_studio_messages add column terms_user_id uuid;
alter table public.hone_studio_messages drop constraint hone_studio_messages_kind_check;
alter table public.hone_studio_messages add constraint hone_studio_messages_kind_check
  check (kind in ('invitation', 'access_ending', 'terms_notice'));
alter table public.hone_studio_messages add constraint hone_studio_messages_terms_version check (
  (kind = 'terms_notice') = (terms_version is not null) and (kind = 'terms_notice') = (terms_user_id is not null) and (terms_version is null or terms_version ~ '^\d{4}-\d{2}-\d{2}$'));
create unique index hone_studio_messages_terms_once on public.hone_studio_messages (terms_version, public.terms_notice_mailbox(recipient))
  where kind = 'terms_notice' and error_code is distinct from 'replaced';
create unique index hone_studio_messages_terms_person on public.hone_studio_messages (terms_version, terms_user_id)
  where kind = 'terms_notice' and error_code is distinct from 'replaced';

create table public.hone_terms_notice_choices (
  user_id          uuid primary key references auth.users (id) on delete cascade,
  left_out         boolean not null,
  decided_by       uuid not null,
  decided_by_email text not null,
  decided_at       timestamptz not null default now()
);
alter table public.hone_terms_notice_choices enable row level security;
revoke all on public.hone_terms_notice_choices from public, anon, authenticated, service_role;
grant select on public.hone_terms_notice_choices to service_role;

create or replace function public.claim_studio_message(p_message uuid default null) returns jsonb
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
   where state = 'pending' and (id = p_message or (p_message is null and kind <> 'terms_notice' and next_attempt_at <= now()))
   order by next_attempt_at, created_at limit 1 for update skip locked;
  if not found then return null; end if;
  update public.hone_studio_messages set state = 'sending', lease = gen_random_uuid(), lease_until = now() + interval '5 minutes',
    attempts = attempts + 1, first_attempt_at = coalesce(first_attempt_at, now()), last_attempt_at = now()
   where id = m.id returning * into m;
  return jsonb_build_object('id', m.id, 'lease', m.lease, 'recipient', m.recipient, 'payload', m.payload);
end $$;

-- The first day (Toronto) on which this person agreed to Hone's Terms in any studio. A membership from before acceptances were
-- saved counts from the day it was made.
create function public.terms_notice_accepted_on(p_user uuid) returns date
language sql stable security definer set search_path = '' as $$
  select min((coalesce(p.terms_accepted_at, p.created_at) at time zone 'America/Toronto')::date)
    from public.practitioners p where p.user_id = p_user;
$$;

-- What decides who gets the email: every studio, its owners, the address each one signs in with, since when, and what an
-- operator chose. Facts only; who is left out, and why, is decided in lib/legal/terms-notice.ts, so the page can show it.
create function public.terms_notice_studios() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', s.id, 'name', s.name,
    'arrangement', (select a.arrangement from public.hone_studio_agreements a where a.studio_id = s.id and a.state = 'accepted'),
    'invited', exists (select 1 from public.pending_invitations i where i.studio_id = s.id and i.role = 'owner'
      and i.status = 'pending' and i.expires_at > now()),
    'owners', (select coalesce(jsonb_agg(jsonb_build_object(
        'user_id', u.id, 'email', u.email, 'active', p.active, 'confirmed', u.email_confirmed_at is not null,
        'accepted_on', public.terms_notice_accepted_on(u.id),
        'left_out', (select c.left_out from public.hone_terms_notice_choices c where c.user_id = u.id),
        'blocked', u.deleted_at is not null or coalesce(u.banned_until > now(), false),
        'first_name', case when lower(u.email) = lower(s.owner_email) then
          (select c.owner_first_name from public.hone_studio_accounts c where c.studio_id = s.id) end,
        'display_name', p.display_name) order by p.created_at, p.id), '[]'::jsonb)
      from public.practitioners p join auth.users u on u.id = p.user_id where p.studio_id = s.id and p.role = 'owner')
    ) order by s.name, s.id), '[]'::jsonb)
  from public.studios s;
$$;

-- Leaves an owner out, or takes that back. For an owner who accepted on or after the publish day, taking it back includes them. p_users is every login behind one mailbox.
create function public.choose_terms_notice(p_users uuid[], p_left_out boolean, p_actor uuid, p_actor_email text) returns text
language plpgsql security definer set search_path = '' as $$
begin
  perform public.platform_rollout_check_actor(p_actor, p_actor_email);
  if p_left_out is null or coalesce(cardinality(p_users), 0) not between 1 and 50 then
    raise exception 'choose_terms_notice: 1 to 50 owners and a choice' using errcode = '22023';
  end if;
  if exists (select 1 from unnest(p_users) as t(id) where not exists (
      select 1 from public.practitioners p where p.user_id = t.id and p.role = 'owner')) then
    return 'changed';
  end if;
  insert into public.hone_terms_notice_choices(user_id, left_out, decided_by, decided_by_email)
    select distinct t.id, p_left_out, p_actor, p_actor_email from unnest(p_users) as t(id) order by t.id
    on conflict (user_id) do update set left_out = excluded.left_out, decided_by = excluded.decided_by,
      decided_by_email = excluded.decided_by_email, decided_at = now();
  perform public.hone_commercial_audit(p_actor, p_actor_email, null, 'terms_notice', p_users[1]::text, 'terms_notice_choice',
    jsonb_build_object('left_out', p_left_out, 'owners', p_users));
  return 'saved';
end $$;

-- One row for each person who has none yet for this version. All or nothing: no row is made when one of them is not an active
-- owner with this confirmed address and an open login, accepted the Terms on or after the publish day and was not included by
-- choice, belongs to an internal studio, was left out, or may already have the email for another publish day and was not chosen
-- again. A row that is there stays as it is, except one that still waits with another text: it was never sent, so it gives way.
-- 'same' is false when that row holds another text than the one the operator has just read.
create function public.queue_terms_notices(p_version text, p_messages jsonb, p_actor uuid, p_actor_email text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  item record;
  made integer := 0;
  answer jsonb;
begin
  perform public.platform_rollout_check_actor(p_actor, p_actor_email);
  if p_version is null or p_version !~ '^\d{4}-\d{2}-\d{2}$' or jsonb_typeof(p_messages) is distinct from 'array'
     or jsonb_array_length(p_messages) not between 1 and 500 then
    raise exception 'queue_terms_notices: a version and 1 to 500 messages' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_array_elements(p_messages) as t(v) where not exists (
      select 1 from public.practitioners p join auth.users u on u.id = p.user_id
       where p.studio_id = (t.v->>'studio_id')::uuid and u.id = (t.v->>'user_id')::uuid
         and p.role = 'owner' and p.active and u.email_confirmed_at is not null
         and u.deleted_at is null and (u.banned_until is null or u.banned_until <= now())
         and lower(u.email) = lower(t.v->'payload'->>'to')
         and (public.terms_notice_accepted_on(u.id) < p_version::date
           or exists (select 1 from public.hone_terms_notice_choices c where c.user_id = u.id and not c.left_out))
         and not exists (select 1 from public.hone_studio_agreements a where a.studio_id = p.studio_id
           and a.state = 'accepted' and a.arrangement = 'internal')))
     or exists (select 1 from jsonb_array_elements(p_messages) as t(v)
       join auth.users u on u.id = (t.v->>'user_id')::uuid
         or public.terms_notice_mailbox(u.email) = public.terms_notice_mailbox(t.v->'payload'->>'to')
       join public.hone_terms_notice_choices c on c.user_id = u.id and c.left_out
       where exists (select 1 from public.practitioners p where p.user_id = u.id and p.role = 'owner'))
     or exists (select 1 from jsonb_array_elements(p_messages) as t(v) join public.hone_studio_messages m
       on m.kind = 'terms_notice' and m.terms_version <> p_version and m.state in ('sending', 'sent', 'delivered', 'uncertain')
         and (m.terms_user_id = (t.v->>'user_id')::uuid
           or public.terms_notice_mailbox(m.recipient) = public.terms_notice_mailbox(t.v->'payload'->>'to'))
       where (t.v->>'again') is distinct from 'true') then
    return jsonb_build_object('status', 'changed');
  end if;
  -- In one order for everybody, so two operators at once wait for each other and never lock each other out.
  for item in select (t.v->>'studio_id')::uuid as studio_id, (t.v->>'user_id')::uuid as user_id, t.v->'payload' as payload
      from jsonb_array_elements(p_messages) as t(v) order by public.terms_notice_mailbox(t.v->'payload'->>'to') loop
    update public.hone_studio_messages m set state = 'failed', settled_at = now(), error_code = 'replaced'
     where m.kind = 'terms_notice' and m.terms_version = p_version and m.state = 'pending' and m.payload <> item.payload
       and (m.terms_user_id = item.user_id
         or public.terms_notice_mailbox(m.recipient) = public.terms_notice_mailbox(item.payload->>'to'));
    insert into public.hone_studio_messages(studio_id, kind, terms_version, terms_user_id, recipient, payload, created_by,
        created_by_email)
      values (item.studio_id, 'terms_notice', p_version, item.user_id, item.payload->>'to', item.payload, p_actor, p_actor_email)
      on conflict do nothing;
    if found then made := made + 1; end if;
  end loop;
  select jsonb_agg(jsonb_build_object('id', m.id, 'state', m.state, 'same', m.payload = t.v->'payload') order by lower(m.recipient))
    into answer from jsonb_array_elements(p_messages) as t(v) join public.hone_studio_messages m
      on m.kind = 'terms_notice' and m.terms_version = p_version and m.error_code is distinct from 'replaced'
       and (m.terms_user_id = (t.v->>'user_id')::uuid
        or public.terms_notice_mailbox(m.recipient) = public.terms_notice_mailbox(t.v->'payload'->>'to'));
  perform public.hone_commercial_audit(p_actor, p_actor_email, null, 'terms_notice', p_version, 'terms_notice_queued',
    jsonb_build_object('chosen', jsonb_array_length(p_messages), 'queued', made));
  return jsonb_build_object('status', 'queued', 'messages', answer);
end $$;

-- What the mail provider says later about a notice it accepted. A bounce is final.
create function public.record_terms_notice_delivery(p_message uuid, p_provider_id text, p_state text, p_code text) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if p_state is null or p_state not in ('delivered', 'bounced') then
    raise exception 'record_terms_notice_delivery: unknown state' using errcode = '22023';
  end if;
  update public.hone_studio_messages set state = p_state, error_code = left(p_code, 100)
   where id = p_message and kind = 'terms_notice' and provider_id = p_provider_id and state in ('sent', 'delivered');
  return found;
end $$;

revoke all on function public.claim_studio_message(uuid) from public, anon, authenticated, service_role;
revoke all on function public.terms_notice_mailbox(text) from public, anon, authenticated, service_role;
revoke all on function public.terms_notice_accepted_on(uuid) from public, anon, authenticated, service_role;
revoke all on function public.choose_terms_notice(uuid[], boolean, uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.terms_notice_studios() from public, anon, authenticated, service_role;
revoke all on function public.queue_terms_notices(text, jsonb, uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.record_terms_notice_delivery(uuid, text, text, text) from public, anon, authenticated, service_role;
grant execute on function public.claim_studio_message(uuid) to service_role;
grant execute on function public.choose_terms_notice(uuid[], boolean, uuid, text) to service_role;
grant execute on function public.terms_notice_studios() to service_role;
grant execute on function public.queue_terms_notices(text, jsonb, uuid, text) to service_role;
grant execute on function public.record_terms_notice_delivery(uuid, text, text, text) to service_role;

commit;
