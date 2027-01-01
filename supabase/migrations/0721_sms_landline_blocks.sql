-- 0721 — HON-214: no text for 90 days to a number that can't receive any.
-- ORDER: apply this BEFORE the application change ships
--
-- Twilio reports error 30006 for a landline or a carrier that it can't reach, and bills the text. 0449 keeps the numbers a US carrier refused
-- (30034). This file lets the same table keep 30006 too, under the reason landline_30006. Such a number gets no text from any sender of the
-- studio. A client who gets another number is not blocked, because the block belongs to the number. 30005 stays without a block: it can be a
-- phone that is off.
--
-- IT ENDS BY ITSELF. The number may have moved to a mobile phone, or its carrier may only have been down. So a 30006 counts for 90 days after
-- the last one. Then one text goes out, and another 30006 begins the 90 days again. A 30034 has no end, as in 0449.
--
-- One pair is one row. When a number with a 30034 also gets a 30006, the row becomes a 30006 row. Its end, or the way back of this file, then
-- ends the 30034 block too, and the next refused text brings that back.
--
-- Needs 0449 only. Without this file the application behaves as with 0449 alone. Nothing is backfilled. A block is no opt-out and changes no
-- consent. The commands stay service_role only.
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regclass('public.sms_destination_blocks') is null
     or to_regprocedure('public.record_sms_destination_block(uuid)') is null
     or to_regprocedure('public.sms_destination_blocked(uuid,text,text)') is null
     or to_regprocedure('public.sms_destination_digest(text)') is null then
    raise exception '0721 needs 0449; refusing' using errcode = '55000';
  end if;
  if to_regprocedure('public.sms_destination_is_landline(uuid,text)') is not null then
    raise exception '0721 is applied already; refusing' using errcode = '55000';
  end if;
end $$;

alter table public.sms_destination_blocks
  drop constraint sms_destination_blocks_reason_check,
  add constraint sms_destination_blocks_reason_check check (reason in ('us_carrier_30034', 'landline_30006'));

create or replace function public.record_sms_destination_block(
  p_message_id uuid
) returns text
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_row    record;
  v_reason text;
begin
  if p_message_id is null then
    return 'invalid_input';
  end if;

  select m.studio_id, m.status, m.provider_error_code, d.sender_key, d.destination_digest
    into v_row
    from public.sms_outbound_messages m
    left join public.sms_send_destinations d
      on d.message_id = m.id and d.studio_id = m.studio_id
   where m.id = p_message_id;
  if not found then
    return 'unknown_message';
  end if;

  v_reason := case v_row.provider_error_code when 30034 then 'us_carrier_30034' when 30006 then 'landline_30006' end;
  if v_reason is null or v_row.status not in ('undelivered', 'failed') then
    return 'not_blocking';
  end if;

  if v_row.destination_digest is null then
    return 'no_destination';
  end if;

  insert into public.sms_destination_blocks as b
    (studio_id, sender_key, destination_digest, reason, last_message_id)
  values
    (v_row.studio_id, v_row.sender_key, v_row.destination_digest, v_reason, p_message_id)
  on conflict (studio_id, sender_key, destination_digest) do update set
    reason          = case when b.reason = 'landline_30006' and b.last_blocked_at > now() - interval '90 days'
                           then b.reason else excluded.reason end,
    occurrences     = case when b.last_message_id is not distinct from excluded.last_message_id
                           then b.occurrences else b.occurrences + 1 end,
    last_blocked_at = greatest(b.last_blocked_at, now()),
    last_message_id = excluded.last_message_id;

  return 'blocked';
end $$;

-- For the send path below and for the studio owner's page. It holds the 90 days; the command above needs them once more.
create function public.sms_destination_is_landline(
  p_studio_id   uuid,
  p_destination text
) returns boolean
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select exists (
    select 1
      from public.sms_destination_blocks b
     where b.studio_id = p_studio_id
       and b.reason = 'landline_30006'
       and b.last_blocked_at > now() - interval '90 days'
       and b.destination_digest = public.sms_destination_digest(p_destination)
  );
$$;

create or replace function public.sms_destination_blocked(
  p_studio_id   uuid,
  p_sender_key  text,
  p_destination text
) returns boolean
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select exists (
    select 1
      from public.sms_destination_blocks b
     where b.studio_id = p_studio_id
       and b.sender_key = p_sender_key
       and b.reason = 'us_carrier_30034'
       and b.destination_digest = public.sms_destination_digest(p_destination)
  ) or public.sms_destination_is_landline(p_studio_id, p_destination);
$$;

revoke all on function public.sms_destination_is_landline(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.sms_destination_is_landline(uuid, text) to service_role;

comment on table public.sms_destination_blocks is
  '0449, 0721 (HON-214). One row per (studio, sender, destination) that Twilio reported as error 30034 (US carrier block) or 30006 (landline or unreachable carrier). A 30006 row counts for every sender of the studio, for 90 days after last_blocked_at. destination_digest is sha256 of the canonical E.164 destination; no phone number is stored. Not a consent record and not an opt-out. Written by record_sms_destination_block, read by sms_destination_blocked and sms_destination_is_landline; service_role only.';
comment on function public.record_sms_destination_block(uuid) is
  '0449, 0721. From the signed Twilio status callback: block the sender and destination noted at send time for the named ledger row, only when that row already records error 30034 or 30006 as undelivered or failed. Returns blocked | not_blocking | no_destination | unknown_message | invalid_input. Idempotent. service_role only.';
comment on function public.sms_destination_blocked(uuid, text, text) is
  '0449, 0721. True when this studio''s sender has a 30034 block for the destination, or a 30006 of the last 90 days from any of its senders. The send path checks it before any claim or provider call. service_role only.';
comment on function public.sms_destination_is_landline(uuid, text) is
  '0721. True when Twilio reported 30006 (landline or unreachable carrier) in the last 90 days for a text of this studio to the destination. It does not prove a landline. For the send path and the owner''s notice. service_role only.';

commit;
