-- DOWN for 0721. Run it BEFORE the way back of 0449. After it a number with a 30006 is texted again, and 0449 blocks 30034 as before.
-- The 30006 rows are deleted, and 0721 does not bring them back. A row that was first a 30034 goes with them. So this refuses (55000) while there are any, unless
-- hone.confirm_0721_landline_count names their exact number for this session. A number is known again after its next text.
begin;
set local lock_timeout = '5s';

do $down$
declare
  v_total bigint;
begin
  lock table public.sms_destination_blocks in access exclusive mode;
  select count(*) into v_total from public.sms_destination_blocks where reason = 'landline_30006';
  if v_total > 0 and pg_catalog.current_setting('hone.confirm_0721_landline_count', true) is distinct from v_total::text then
    raise exception using
      errcode = '55000',
      message = '0721 down refused: ' || v_total || ' numbers with a 30006 would be deleted',
      hint = 'Set hone.confirm_0721_landline_count = ''' || v_total || ''' for this session and run again.';
  end if;
  delete from public.sms_destination_blocks where reason = 'landline_30006';
end
$down$;

alter table public.sms_destination_blocks
  drop constraint sms_destination_blocks_reason_check,
  add constraint sms_destination_blocks_reason_check check (reason in ('us_carrier_30034'));

drop function public.sms_destination_is_landline(uuid, text);

create or replace function public.record_sms_destination_block(
  p_message_id uuid
) returns text
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_row record;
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

  if v_row.provider_error_code is distinct from 30034
     or v_row.status not in ('undelivered', 'failed') then
    return 'not_blocking';
  end if;

  if v_row.destination_digest is null then
    return 'no_destination';
  end if;

  insert into public.sms_destination_blocks as b
    (studio_id, sender_key, destination_digest, last_message_id)
  values
    (v_row.studio_id, v_row.sender_key, v_row.destination_digest, p_message_id)
  on conflict (studio_id, sender_key, destination_digest) do update set
    occurrences     = case when b.last_message_id is not distinct from excluded.last_message_id
                           then b.occurrences else b.occurrences + 1 end,
    last_blocked_at = greatest(b.last_blocked_at, now()),
    last_message_id = excluded.last_message_id;

  return 'blocked';
end $$;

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
       and b.destination_digest = public.sms_destination_digest(p_destination)
  );
$$;

comment on table public.sms_destination_blocks is
  '0449 (HON-214). One row per (studio, sender, destination) that Twilio reported as error 30034 (US carrier block). destination_digest is sha256 of the canonical E.164 destination; no phone number is stored. Not a consent record and not an opt-out. Written by record_sms_destination_block, read by sms_destination_blocked; service_role only.';
comment on function public.record_sms_destination_block(uuid) is
  '0449. From the signed Twilio status callback: block the sender and destination noted at send time for the named ledger row, only when that row already records error 30034 as undelivered or failed. Returns blocked | not_blocking | no_destination | unknown_message | invalid_input. Idempotent. service_role only.';
comment on function public.sms_destination_blocked(uuid, text, text) is
  '0449. True when this studio''s sender has a 30034 block for the destination. The send path checks it before any claim or provider call. service_role only.';

commit;
