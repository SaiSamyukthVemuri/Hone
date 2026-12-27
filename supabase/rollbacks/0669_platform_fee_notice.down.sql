-- Way back for 0669. Put back the application without the fee notice first. Refuses while such an email exists: the rows say which owner was told and when.
-- A day that was recorded stays in studio_platform_fee_settings.
begin;
set local lock_timeout = '5s';
do $$
begin
  if exists (select 1 from public.hone_studio_messages where kind = 'platform_fee_notice') then
    raise exception '0669 down: notices of the platform fee exist' using errcode = '23514';
  end if;
end $$;
drop function public.record_platform_fee_notice(uuid, boolean, uuid, text);
drop function public.queue_platform_fee_notice(uuid, integer, text, jsonb, uuid, text);
drop function public.platform_fee_notice_owners(uuid);

-- Both as 0607 made them.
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

create or replace function public.record_terms_notice_delivery(p_message uuid, p_provider_id text, p_state text, p_code text) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if p_state is null or p_state not in ('delivered', 'bounced') then
    raise exception 'record_terms_notice_delivery: unknown state' using errcode = '22023';
  end if;
  update public.hone_studio_messages set state = p_state, error_code = left(p_code, 100)
   where id = p_message and kind = 'terms_notice' and provider_id = p_provider_id and state in ('sent', 'delivered');
  return found;
end $$;

drop index public.hone_studio_messages_fee_notice_once;
alter table public.hone_studio_messages drop constraint hone_studio_messages_fee_notice;
alter table public.hone_studio_messages drop constraint hone_studio_messages_kind_check;
alter table public.hone_studio_messages add constraint hone_studio_messages_kind_check
  check (kind in ('invitation', 'access_ending', 'terms_notice'));
alter table public.hone_studio_messages drop column fee_wording;
alter table public.hone_studio_messages drop column fee_bps;
commit;
