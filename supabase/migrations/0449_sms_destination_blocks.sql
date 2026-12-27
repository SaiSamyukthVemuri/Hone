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
--   * public.sms_send_destinations: the sender and destination digest each ledger row was actually sent with, written
--     by note_sms_send_destination after the claim and before the provider call. It cascades with its ledger row.
--   * record_sms_destination_block: called by the signed status callback. It writes a block only when the named ledger
--     row already carries provider error 30034 with an undelivered or failed status, and it blocks exactly the sender
--     and destination noted for that row at send time, so a phone number changed since the send is not blocked and no
--     phone number passes through the callback route. Idempotent.
--   * sms_destination_blocked: the send path's check before any claim or provider call.
--   * Retention: deleting a client, or deleting or removing a waitlist entry, deletes the blocks and send notes for its
--     number in that studio, unless another client or live entry of the studio still holds that number.
--
-- What a block is not. It is not a client opt-out and changes no consent field. It is scoped to the sender, so a studio
-- that later sends from a different, US-capable sender is not blocked by it. Both commands are service_role only.
--
-- The app behaves as before until this is applied: a missing command reads as "not blocked" and the callback is still
-- acknowledged.
-- ORDER: apply this BEFORE the application change ships

begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regclass('public.studios') is null
     or to_regclass('public.sms_outbound_messages') is null
     or to_regclass('public.new_client_waitlist_entries') is null
     or to_regclass('public.new_client_waitlist_invitations') is null
     or to_regclass('public.clients') is null
     or to_regprocedure('public.sms_normalized_phone(text)') is null then
    raise exception '0449: a prerequisite is missing; refusing' using errcode = '55000';
  end if;
  if to_regclass('public.sms_destination_blocks') is not null
     or to_regclass('public.sms_send_destinations') is not null
     or to_regprocedure('public.note_sms_send_destination(uuid,text,text)') is not null
     or to_regprocedure('public.record_sms_destination_block(uuid)') is not null
     or to_regprocedure('public.sms_destination_erase_for_number(uuid,text)') is not null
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

-- The erase path matches a studio and a digest without the sender; the primary key leads with the sender after the studio.
create index sms_destination_blocks_studio_digest_idx
  on public.sms_destination_blocks (studio_id, destination_digest);

alter table public.sms_destination_blocks enable row level security;
revoke all on public.sms_destination_blocks from public, anon, authenticated, service_role;

-- The one definition of a destination's digest: the canonical SMS destination, then sha256. Null when the input is not a
-- sendable number. Called only inside the commands and retention functions below; no role may call it directly. PL/pgSQL, so
-- that its plan is kept between calls.
create function public.sms_destination_digest(p_destination text)
returns text
language plpgsql
immutable
set search_path = pg_catalog, pg_temp
as $$
begin
  return encode(sha256(convert_to('hone-sms-destination-v1:' || public.sms_normalized_phone(p_destination), 'UTF8')), 'hex');
end $$;

create table public.sms_send_destinations (
  message_id         uuid primary key references public.sms_outbound_messages (id) on delete cascade,
  studio_id          uuid not null references public.studios (id) on delete cascade,
  sender_key         text not null,
  destination_digest text not null,
  noted_at           timestamptz not null default now(),
  constraint sms_send_destinations_sender_key_check
    check (sender_key ~ '^(MG[0-9a-fA-F]{32}|\+[0-9]{8,15})$'),
  constraint sms_send_destinations_digest_check check (destination_digest ~ '^[0-9a-f]{64}$')
);

create index sms_send_destinations_studio_digest_idx
  on public.sms_send_destinations (studio_id, destination_digest);

alter table public.sms_send_destinations enable row level security;
revoke all on public.sms_send_destinations from public, anon, authenticated, service_role;

-- From the send path, after the claim and before the provider call: note the sender and destination this ledger row is
-- sent with. The studio is the ledger row's own. First note wins; a retry of the same row does not move it.
create function public.note_sms_send_destination(
  p_message_id  uuid,
  p_sender_key  text,
  p_destination text
) returns boolean
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_digest text := public.sms_destination_digest(p_destination);
begin
  if p_message_id is null or v_digest is null or p_sender_key is null
     or p_sender_key !~ '^(MG[0-9a-fA-F]{32}|\+[0-9]{8,15})$' then
    return false;
  end if;

  insert into public.sms_send_destinations (message_id, studio_id, sender_key, destination_digest)
  select m.id, m.studio_id, p_sender_key, v_digest
    from public.sms_outbound_messages m
   where m.id = p_message_id
  on conflict (message_id) do nothing;

  return exists (select 1 from public.sms_send_destinations d where d.message_id = p_message_id);
end $$;

create function public.record_sms_destination_block(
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

-- Retention. When a client is deleted, or a waitlist entry is deleted or removed, the blocks and send notes for its number
-- in that studio go too, unless another client or live entry of the studio still holds the number. The cheap lookup comes
-- first, so deleting a person with no block or note costs two index probes. The people of the studio are compared by the canonical
-- number: clients.sms_phone (stored, 0199), and for the waitlist the index of 0210.
create function public.sms_destination_erase_for_number(p_studio_id uuid, p_phone text)
returns void
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_phone  text := public.sms_normalized_phone(p_phone);
  v_digest text := public.sms_destination_digest(p_phone);
begin
  if p_studio_id is null or v_digest is null then
    return;
  end if;
  if not exists (select 1 from public.sms_destination_blocks b
                  where b.studio_id = p_studio_id and b.destination_digest = v_digest)
     and not exists (select 1 from public.sms_send_destinations d
                      where d.studio_id = p_studio_id and d.destination_digest = v_digest) then
    return;
  end if;
  if exists (select 1 from public.clients c
              where c.studio_id = p_studio_id and c.sms_phone = v_phone)
     or exists (select 1 from public.new_client_waitlist_entries e
                 where e.studio_id = p_studio_id and e.status <> 'removed'
                   and public.sms_normalized_phone(e.phone) = v_phone) then
    return;
  end if;
  delete from public.sms_destination_blocks b where b.studio_id = p_studio_id and b.destination_digest = v_digest;
  delete from public.sms_send_destinations d where d.studio_id = p_studio_id and d.destination_digest = v_digest;
end $$;

create function public.clients_erase_sms_destination()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  perform public.sms_destination_erase_for_number(old.studio_id, old.phone);
  return null;
end $$;

create function public.new_client_waitlist_entries_erase_sms_destination()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_op = 'DELETE' then
    perform public.sms_destination_erase_for_number(old.studio_id, old.phone);
  elsif new.status = 'removed' and old.status is distinct from 'removed' then
    perform public.sms_destination_erase_for_number(new.studio_id, new.phone);
  end if;
  return null;
end $$;

create trigger clients_erase_sms_destination
  after delete on public.clients
  for each row execute function public.clients_erase_sms_destination();

create trigger new_client_waitlist_entries_erase_sms_destination
  after delete or update of status on public.new_client_waitlist_entries
  for each row execute function public.new_client_waitlist_entries_erase_sms_destination();

revoke all on function public.sms_destination_digest(text) from public, anon, authenticated, service_role;
revoke all on function public.note_sms_send_destination(uuid, text, text) from public, anon, authenticated, service_role;
revoke all on function public.record_sms_destination_block(uuid) from public, anon, authenticated, service_role;
revoke all on function public.sms_destination_erase_for_number(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.clients_erase_sms_destination() from public, anon, authenticated, service_role;
revoke all on function public.new_client_waitlist_entries_erase_sms_destination() from public, anon, authenticated, service_role;
revoke all on function public.sms_destination_blocked(uuid, text, text) from public, anon, authenticated, service_role;
grant execute on function public.note_sms_send_destination(uuid, text, text) to service_role;
grant execute on function public.record_sms_destination_block(uuid) to service_role;
grant execute on function public.sms_destination_blocked(uuid, text, text) to service_role;

comment on table public.sms_destination_blocks is
  '0449 (HON-214). One row per (studio, sender, destination) that Twilio reported as error 30034 (US carrier block). destination_digest is sha256 of the canonical E.164 destination; no phone number is stored. Not a consent record and not an opt-out. Written by record_sms_destination_block, read by sms_destination_blocked; service_role only.';
comment on table public.sms_send_destinations is
  '0449 (HON-214). The sender and destination digest each SMS ledger row was sent with, noted after the claim and before the provider call. Cascades with its ledger row. No phone number is stored. service_role only.';
comment on function public.note_sms_send_destination(uuid, text, text) is
  '0449. From the send path, before the provider call: note the sender and the destination digest for the named ledger row. First note wins. Returns true when the row has a note. service_role only.';
comment on function public.record_sms_destination_block(uuid) is
  '0449. From the signed Twilio status callback: block the sender and destination noted at send time for the named ledger row, only when that row already records error 30034 as undelivered or failed. Returns blocked | not_blocking | no_destination | unknown_message | invalid_input. Idempotent. service_role only.';
comment on function public.sms_destination_blocked(uuid, text, text) is
  '0449. True when this studio''s sender has a 30034 block for the destination. The send path checks it before any claim or provider call. service_role only.';

commit;
