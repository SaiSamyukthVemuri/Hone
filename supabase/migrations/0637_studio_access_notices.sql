-- ORDER: apply this BEFORE the application change ships
-- 0637: one email to the owner when Hone suspends a studio, and one when it opens it again, in the outbox of 0599.
-- It writes no row and sends nothing. An email is made only by queue_studio_access_notice, after an operator closed or opened a studio.
-- One closing gets each email once: a unique index refuses a second row for good, also when two operators press at the same moment.
-- The database picks the address: one owner of that studio with a confirmed sign-in address, first the one the studio is registered on.
-- No client and no other team member is ever read for it.
-- claim_studio_message is the one of 0607 with one more rule: an email that is no longer true never leaves.
-- Needs 0607 and 0632. Rollback: supabase/rollbacks/0637_studio_access_notices.down.sql, only while no such email exists.
-- Proved in tests/db/studio-access-notices-0637.db.test.ts.
begin;
set local lock_timeout = '5s';

-- What this file expects to find. With anything else it stops before it changes something.
do $$
begin
  if to_regprocedure('public.queue_studio_access_notice(uuid,text,jsonb,uuid,text)') is not null then
    raise exception '0637 is already applied' using errcode = '23514';
  end if;
  if (select md5(prosrc) from pg_catalog.pg_proc where oid = to_regprocedure('public.claim_studio_message(uuid)')) is distinct from 'd02d89003417f6039a8bbf17653f9a83' then
    raise exception '0637: public.claim_studio_message(uuid) is not the text this file expects to find' using errcode = '23514';
  end if;
  if not exists (select 1 from pg_catalog.pg_attribute a where a.attrelid = to_regclass('public.hone_studio_closures') and a.attname = 'ended_at' and a.attnum > 0 and not a.attisdropped) then
    raise exception '0637: hone_studio_closures.ended_at is missing' using errcode = '23514';
  end if;
end $$;

alter table public.hone_studio_messages add column closure_id uuid references public.hone_studio_closures (id) on delete restrict;
alter table public.hone_studio_messages drop constraint hone_studio_messages_kind_check;
alter table public.hone_studio_messages add constraint hone_studio_messages_kind_check
  check (kind in ('invitation', 'access_ending', 'terms_notice', 'access_suspended', 'access_reopened'));
alter table public.hone_studio_messages add constraint hone_studio_messages_closure
  check ((kind in ('access_suspended', 'access_reopened')) = (closure_id is not null));
create unique index hone_studio_messages_closure_once on public.hone_studio_messages (closure_id, kind) where closure_id is not null;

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
  -- An email about access that is no longer true never leaves: suspended while the studio is open, or open while it is closed.
  update public.hone_studio_messages w set state = 'failed', settled_at = now(), error_code = 'no_longer_valid'
   where w.state = 'pending' and w.kind in ('access_suspended', 'access_reopened') and (w.kind = 'access_suspended') is distinct from
     exists (select 1 from public.hone_studio_closures c where c.studio_id = w.studio_id and c.ended_at is null);
  select * into m from public.hone_studio_messages
   where state = 'pending' and (id = p_message or (p_message is null and kind <> 'terms_notice' and next_attempt_at <= now()))
   order by next_attempt_at, created_at limit 1 for update skip locked;
  if not found then return null; end if;
  update public.hone_studio_messages set state = 'sending', lease = gen_random_uuid(), lease_until = now() + interval '5 minutes',
    attempts = attempts + 1, first_attempt_at = coalesce(first_attempt_at, now()), last_attempt_at = now()
   where id = m.id returning * into m;
  return jsonb_build_object('id', m.id, 'lease', m.lease, 'recipient', m.recipient, 'payload', m.payload);
end $$;
revoke all on function public.claim_studio_message(uuid) from public, anon, authenticated, service_role;
grant execute on function public.claim_studio_message(uuid) to service_role;

-- p_message comes without an address. Answers 'queued' with the message, 'already' when this closing has this email, 'no_owner', or
-- 'changed' when the studio is not in that state any more.
create function public.queue_studio_access_notice(p_closure uuid, p_kind text, p_message jsonb, p_actor uuid, p_actor_email text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  c public.hone_studio_closures;
  address text;
  message uuid;
begin
  perform public.platform_rollout_check_actor(p_actor, p_actor_email);
  if p_kind is null or p_kind not in ('access_suspended', 'access_reopened') then
    raise exception 'queue_studio_access_notice: unknown kind' using errcode = '22023';
  end if;
  select * into c from public.hone_studio_closures x where x.id = p_closure;
  if not found then return jsonb_build_object('status', 'changed'); end if;
  perform 1 from public.studios s where s.id = c.studio_id for update;
  select * into c from public.hone_studio_closures x where x.id = p_closure;
  if exists (select 1 from public.hone_studio_messages m where m.closure_id = p_closure and m.kind = p_kind) then
    return jsonb_build_object('status', 'already');
  end if;
  if (p_kind = 'access_suspended' and (c.kind <> 'suspended' or c.ended_at is not null))
     or (p_kind = 'access_reopened' and exists (select 1 from public.hone_studio_closures x
       where x.studio_id = c.studio_id and (x.ended_at is null or x.started_at > c.started_at))) then
    return jsonb_build_object('status', 'changed');
  end if;
  select u.email into address from public.practitioners p join auth.users u on u.id = p.user_id join public.studios s on s.id = p.studio_id
   where p.studio_id = c.studio_id and p.role = 'owner' and u.email_confirmed_at is not null
     and u.deleted_at is null and (u.banned_until is null or u.banned_until <= now())
     and (p.active or exists (select 1 from public.hone_studio_closure_members m
       where m.closure_id = p_closure and m.member_kind = 'practitioner' and m.member_id = p.id))
   order by lower(u.email) = lower(s.owner_email) desc, p.created_at, p.id limit 1;
  if address is null then return jsonb_build_object('status', 'no_owner'); end if;
  insert into public.hone_studio_messages (studio_id, closure_id, kind, recipient, payload, created_by, created_by_email)
  values (c.studio_id, p_closure, p_kind, address, p_message || jsonb_build_object('to', address), p_actor, p_actor_email) returning id into message;
  perform public.hone_commercial_audit(p_actor, p_actor_email, c.studio_id, 'studio', c.studio_id::text, 'studio_access_notice_queued',
    jsonb_build_object('notice', p_kind));
  return jsonb_build_object('status', 'queued', 'message_id', message);
end $$;
revoke all on function public.queue_studio_access_notice(uuid, text, jsonb, uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.queue_studio_access_notice(uuid, text, jsonb, uuid, text) to service_role;

commit;
