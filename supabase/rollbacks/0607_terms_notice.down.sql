-- Way back for 0607. Put back the application without the Terms notice page first. Refuses while such an email exists: the
-- rows say who was told and when, and without them a second email could go out. It drops the choices of who is left out: check them all again after a new apply.
begin;
set local lock_timeout = '5s';
do $$
begin
  if exists (select 1 from public.hone_studio_messages where kind = 'terms_notice') then
    raise exception '0607 down: Terms notices exist' using errcode = '23514';
  end if;
end $$;
drop function public.record_terms_notice_delivery(uuid, text, text, text);
drop function public.queue_terms_notices(text, jsonb, uuid, text);
drop function public.choose_terms_notice(uuid[], boolean, uuid, text);
drop function public.terms_notice_studios();
drop function public.terms_notice_accepted_on(uuid);
drop table public.hone_terms_notice_choices;

-- As 0599 made it.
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
   where state = 'pending' and (id = p_message or (p_message is null and next_attempt_at <= now()))
   order by next_attempt_at, created_at limit 1 for update skip locked;
  if not found then return null; end if;
  update public.hone_studio_messages set state = 'sending', lease = gen_random_uuid(), lease_until = now() + interval '5 minutes',
    attempts = attempts + 1, first_attempt_at = coalesce(first_attempt_at, now()), last_attempt_at = now()
   where id = m.id returning * into m;
  return jsonb_build_object('id', m.id, 'lease', m.lease, 'recipient', m.recipient, 'payload', m.payload);
end $$;

drop index public.hone_studio_messages_terms_once;
drop index public.hone_studio_messages_terms_person;
drop function public.terms_notice_mailbox(text);
alter table public.hone_studio_messages drop constraint hone_studio_messages_terms_version;
alter table public.hone_studio_messages drop constraint hone_studio_messages_kind_check;
alter table public.hone_studio_messages add constraint hone_studio_messages_kind_check
  check (kind in ('invitation', 'access_ending'));
alter table public.hone_studio_messages drop column terms_user_id;
alter table public.hone_studio_messages drop column terms_version;
commit;
