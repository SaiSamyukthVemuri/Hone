-- 0449 SMS DESTINATION BLOCKS (HON-214). Forward migration. Depends on public.studios, public.sms_outbound_messages (0206)
-- and public.sms_normalized_phone (WAIT S3).
--
-- Why. A US carrier refuses a text from a sender that is not registered for US messaging and Twilio reports error 30034 on
-- the status callback, after the message was accepted and billed. Hone kept sending to that destination, so every later
-- confirmation and reminder was blocked and billed again.
--
-- What this adds.
--   * public.sms_destination_blocks: one row per (studio, sender, destination) that Twilio reported as 30034. The
--     destination is stored only as a sha256 hex digest of its canonical E.164 form; no phone number is stored.
--   * record_sms_destination_block: called by the signed status callback. It writes a block only when the named ledger
--     row already carries provider error 30034 with an undelivered or failed status. The destination is read here from
--     the row's own subject (the appointment's client, or the waitlist entry), so no phone number passes through the
--     callback route. Idempotent.
--   * sms_destination_blocked: the send path's check before any claim or provider call.
--
-- What a block is not. It is not a client opt-out and changes no consent field. It is scoped to the sender, so a studio
-- that later sends from a different, US-capable sender is not blocked by it. Both commands are service_role only.
--
-- The app behaves as before until this is applied: a missing command reads as "not blocked" and the callback is still
-- acknowledged.

begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regclass('public.studios') is null
     or to_regclass('public.sms_outbound_messages') is null
     or to_regclass('public.new_client_waitlist_entries') is null
     or to_regclass('public.new_client_waitlist_invitations') is null
     or to_regprocedure('public.sms_normalized_phone(text)') is null then
    raise exception '0449: a prerequisite is missing; refusing' using errcode = '55000';
  end if;
  if to_regclass('public.sms_destination_blocks') is not null
     or to_regprocedure('public.record_sms_destination_block(uuid,text)') is not null
     or to_regprocedure('public.sms_destination_blocked(uuid,text,text)') is not null
     or to_regprocedure('public.sms_destination_digest(text)') is not null then
    raise exception '0449: an sms destination block object already exists' using errcode = '55000';
  end if;
end $$;

create table public.sms_destination_blocks (
  studio_id          uuid not null references public.studios (id) on delete cascade,
  sender_key         text not null,
  destination_digest text not null,
  reason             text not null default 'us_carrier_30034',
  occurrences        integer not null default 1,
  first_blocked_at   timestamptz not null default now(),
  last_blocked_at    timestamptz not null default now(),
  last_message_id    uuid references public.sms_outbound_messages (id) on delete set null,
  primary key (studio_id, sender_key, destination_digest),
  constraint sms_destination_blocks_sender_key_check
    check (sender_key ~ '^(MG[0-9a-fA-F]{32}|\+[0-9]{8,15})$'),
  constraint sms_destination_blocks_digest_check check (destination_digest ~ '^[0-9a-f]{64}$'),
  constraint sms_destination_blocks_reason_check check (reason in ('us_carrier_30034')),
  constraint sms_destination_blocks_occurrences_check check (occurrences >= 1),
  constraint sms_destination_blocks_seen_check check (last_blocked_at >= first_blocked_at)
);

alter table public.sms_destination_blocks enable row level security;
alter table public.sms_destination_blocks force row level security;
revoke all on public.sms_destination_blocks from public, anon, authenticated, service_role;

-- The one definition of a destination's digest: the canonical SMS destination, then sha256. Null when the input is not a
-- sendable number. Called only inside the two commands below; no role may call it directly.
create function public.sms_destination_digest(p_destination text)
returns text
language sql
immutable
set search_path = pg_catalog, pg_temp
as $$
  select case
           when public.sms_normalized_phone(p_destination) is null then null
           else encode(sha256(convert_to('hone-sms-destination-v1:' || public.sms_normalized_phone(p_destination), 'UTF8')), 'hex')
         end;
$$;

create function public.record_sms_destination_block(
  p_message_id uuid,
  p_sender_key text
) returns text
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_row    record;
  v_digest text;
begin
  if p_message_id is null or p_sender_key is null
     or p_sender_key !~ '^(MG[0-9a-fA-F]{32}|\+[0-9]{8,15})$' then
    return 'invalid_input';
  end if;

  select m.studio_id, m.status, m.provider_error_code,
         coalesce(c.phone, ie.phone, je.phone) as destination
    into v_row
    from public.sms_outbound_messages m
    left join public.appointments a
      on a.id = m.appointment_id and a.studio_id = m.studio_id
    left join public.clients c
      on c.id = a.client_id and c.studio_id = m.studio_id
    left join public.new_client_waitlist_invitations i
      on i.id = m.waitlist_invitation_id and i.studio_id = m.studio_id
    left join public.new_client_waitlist_entries ie
      on ie.id = i.entry_id and ie.studio_id = m.studio_id
    left join public.new_client_waitlist_entries je
      on je.id = m.waitlist_entry_id and je.studio_id = m.studio_id
   where m.id = p_message_id;
  if not found then
    return 'unknown_message';
  end if;

  if v_row.provider_error_code is distinct from 30034
     or v_row.status not in ('undelivered', 'failed') then
    return 'not_blocking';
  end if;

  v_digest := public.sms_destination_digest(v_row.destination);
  if v_digest is null then
    return 'no_destination';
  end if;

  insert into public.sms_destination_blocks as b
    (studio_id, sender_key, destination_digest, last_message_id)
  values
    (v_row.studio_id, p_sender_key, v_digest, p_message_id)
  on conflict (studio_id, sender_key, destination_digest) do update set
    occurrences     = case when b.last_message_id is not distinct from excluded.last_message_id
                           then b.occurrences else b.occurrences + 1 end,
    last_blocked_at = greatest(b.last_blocked_at, now()),
    last_message_id = excluded.last_message_id;

  return 'blocked';
end $$;

create function public.sms_destination_blocked(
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

revoke all on function public.sms_destination_digest(text) from public, anon, authenticated, service_role;
revoke all on function public.record_sms_destination_block(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.sms_destination_blocked(uuid, text, text) from public, anon, authenticated, service_role;
grant execute on function public.record_sms_destination_block(uuid, text) to service_role;
grant execute on function public.sms_destination_blocked(uuid, text, text) to service_role;

comment on table public.sms_destination_blocks is
  '0449 (HON-214). One row per (studio, sender, destination) that Twilio reported as error 30034 (US carrier block). destination_digest is sha256 of the canonical E.164 destination; no phone number is stored. Not a consent record and not an opt-out. Written by record_sms_destination_block, read by sms_destination_blocked; service_role only.';
comment on function public.record_sms_destination_block(uuid, text) is
  '0449. From the signed Twilio status callback: block the destination for the studio and sender of the named ledger row, only when that row already records error 30034 as undelivered or failed. The destination is read from the row''s own subject. Returns blocked | not_blocking | no_destination | unknown_message | invalid_input. Idempotent. service_role only.';
comment on function public.sms_destination_blocked(uuid, text, text) is
  '0449. True when this studio''s sender has a 30034 block for the destination. The send path checks it before any claim or provider call. service_role only.';

commit;
