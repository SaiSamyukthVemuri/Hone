-- Way back for 0637. Put back the application without these emails first. It stops while such an email exists: the rows say who was
-- told and when. Run it before the way back of 0632.
begin;
set local lock_timeout = '5s';
do $$
begin
  if exists (select 1 from public.hone_studio_messages where closure_id is not null) then
    raise exception '0637 down: emails about access exist' using errcode = '23514';
  end if;
end $$;
drop function public.queue_studio_access_notice(uuid, text, jsonb, uuid, text);

-- As 0607 made it.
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
revoke all on function public.claim_studio_message(uuid) from public, anon, authenticated, service_role;
grant execute on function public.claim_studio_message(uuid) to service_role;

drop index public.hone_studio_messages_closure_once;
alter table public.hone_studio_messages drop constraint hone_studio_messages_closure;
alter table public.hone_studio_messages drop constraint hone_studio_messages_kind_check;
alter table public.hone_studio_messages add constraint hone_studio_messages_kind_check
  check (kind in ('invitation', 'access_ending', 'terms_notice'));
alter table public.hone_studio_messages drop column closure_id;
commit;
