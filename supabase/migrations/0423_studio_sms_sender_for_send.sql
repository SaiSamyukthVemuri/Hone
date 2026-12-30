-- ---------------------------------------------------------------------------
-- 0423 -- THE APPROVED SENDER A STUDIO'S TEXTS LEAVE FROM (HON-93)
-- ---------------------------------------------------------------------------
--
-- 0194's `resolve_active_studio_sms_sender` returns only the Messaging Service
-- id, and its return type cannot be widened in place. Sending needs the number
-- as well, because 0410 keys STOP and START to the number a client texted, so a
-- STOP to one studio's number must not block another's.
--
-- Product rule (owner decision, 5 Dec 2026; amended 10 Dec 2026): a studio's texts leave
-- from its APPROVED sender. This function never falls back: zero rows means the
-- studio has no approved sender. The application then gives Hone's shared number
-- only to a studio on the operator's fail-closed allowlist that is not paused;
-- any other studio without an approved sender sends NO SMS, for appointment or
-- waitlist texts. For US texting, APPROVED means two things together:
--
--   1. the sender is `active` -- 0191's readiness CHECK proves the number was
--      bought, attached to a Messaging Service and test-sent successfully; and
--   2. the A2P campaign recorded for THAT sender (0229) is `verified`, was
--      checked for the same number and the same Messaging Service the sender
--      holds now. A binding checked for another number or service proves
--      nothing about this one.
--
-- The whole approval predicate is the WHERE clause below, in one place. Relaxing
-- it to "active only" is a one-clause change to this function.
--
-- Returns a SET, like 0194: one live row per studio is guaranteed by
-- studio_sms_senders_one_live_per_studio, and a set lets a violated invariant
-- surface as ambiguity for the caller to refuse rather than as a silently
-- chosen first row. Zero rows means "no approved sender": a configuration
-- fact, never an error. No claim key, lease, phone_number_sid or other studio.
-- ORDER: deploy-first-compatible (the old and the new application both work whether or not this migration is in production; the receipt names the tests that prove it)

begin;
set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- KEYED HASH of the retained phone number (HON-93, expand step)
-- ---------------------------------------------------------------------------
-- `sms_keyword_events` keeps every STOP and START for good, so the client's number is kept as HMAC-SHA-256(key, prefix || E.164) instead of in
-- the clear. The KEY is never in the database: the application hashes (lib/sms/phone-hash-core.ts) and hands these functions the hashes, and SQL
-- only compares them. This migration is the EXPAND step: it adds the hash columns and teaches every command to write hash-only rows and to match
-- a number under every key in the keyring. Plaintext stays on pre-existing rows (0410's legacy backfill writes some) until the operator backfill
-- has filled their hashes AND a verification pass has passed; dropping the plaintext column is a SEPARATE later migration, not this one.
alter table public.sms_keyword_events add column if not exists phone_hash bytea;
alter table public.sms_keyword_events add column if not exists hash_key_id text;
alter table public.sms_keyword_events alter column phone_e164 drop not null;

alter table public.sms_keyword_events drop constraint if exists sms_keyword_events_hash_shape_check;
alter table public.sms_keyword_events add constraint sms_keyword_events_hash_shape_check check (
  (phone_hash is null) = (hash_key_id is null)
  and (phone_hash is null or octet_length(phone_hash) = 32)
  and (hash_key_id is null or hash_key_id ~ '^[a-z0-9_-]{1,32}$')
);
-- every row names its number one way or the other
alter table public.sms_keyword_events drop constraint if exists sms_keyword_events_phone_identity_check;
alter table public.sms_keyword_events add constraint sms_keyword_events_phone_identity_check check (phone_e164 is not null or phone_hash is not null);

create index if not exists sms_keyword_events_hash_idx on public.sms_keyword_events (hash_key_id, phone_hash, sender_e164, seq);

-- The append-only guard stays, with two narrow exceptions. First, the one-time hash backfill (a flag only the backfill function sets, transaction-local):
-- an UPDATE that fills a NULL hash and NULL key id on a row, and changes nothing else. An existing hash can never be overwritten, and no other
-- column can change. The guard is never disabled.
create or replace function public.sms_keyword_events_guard()
returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_op = 'UPDATE' and tg_level = 'ROW' then
    -- OLD and NEW are only touched here, so TRUNCATE and DELETE never depend on evaluation order.
    if pg_catalog.current_setting('hone.sms_keyword_backfill', true) = 'on'
       and old.phone_hash is null and old.hash_key_id is null
       and new.phone_hash is not null and new.hash_key_id is not null
       and (pg_catalog.to_jsonb(new) - 'phone_hash' - 'hash_key_id') = (pg_catalog.to_jsonb(old) - 'phone_hash' - 'hash_key_id')
    then
      return new;
    end if;
    -- 0427's legacy attribution (a flag only attribute_legacy_sms_stops sets, transaction-local): a pre-stack backfilled STOP with no
    -- sender gets the sender the operator named, and nothing else changes. A row with a sender, or any other source, never changes.
    if pg_catalog.current_setting('hone.sms_legacy_attribution', true) = 'on'
       and old.sender_e164 is null and old.kind = 'stop' and old.source = 'legacy_row_opt_out'
       and new.sender_e164 is not null and new.sender_e164 ~ '^\+[1-9][0-9]{7,14}$'
       and (pg_catalog.to_jsonb(new) - 'sender_e164') = (pg_catalog.to_jsonb(old) - 'sender_e164')
    then
      return new;
    end if;
  end if;
  raise exception 'sms_keyword_events is append-only' using errcode = 'check_violation';
end;
$$;
revoke all privileges on function public.sms_keyword_events_guard() from public, anon, authenticated, service_role;

-- Who ran the backfill, when, and how many rows it filled. Append-only, never read by a verdict, no number and no hash.
create table if not exists public.sms_keyword_backfill_runs (
  id          uuid primary key default gen_random_uuid(),
  ran_at      timestamptz not null default pg_catalog.clock_timestamp(),
  ran_by      text not null check (char_length(ran_by) between 1 and 80),
  db_user     text not null,
  key_id      text not null check (key_id ~ '^[a-z0-9_-]{1,32}$'),
  rows_filled integer not null check (rows_filled >= 0)
);
alter table public.sms_keyword_backfill_runs enable row level security;
alter table public.sms_keyword_backfill_runs force row level security;
revoke all on public.sms_keyword_backfill_runs from public, anon, authenticated, service_role;
create or replace function public.sms_keyword_backfill_runs_guard()
returns trigger language plpgsql set search_path = pg_catalog, pg_temp
as $$ begin raise exception 'sms_keyword_backfill_runs is append-only' using errcode = 'check_violation'; end; $$;
revoke all privileges on function public.sms_keyword_backfill_runs_guard() from public, anon, authenticated, service_role;
drop trigger if exists sms_keyword_backfill_runs_row_guard on public.sms_keyword_backfill_runs;
create trigger sms_keyword_backfill_runs_row_guard before update or delete on public.sms_keyword_backfill_runs
  for each row execute function public.sms_keyword_backfill_runs_guard();
drop trigger if exists sms_keyword_backfill_runs_truncate_guard on public.sms_keyword_backfill_runs;
create trigger sms_keyword_backfill_runs_truncate_guard before truncate on public.sms_keyword_backfill_runs
  for each statement execute function public.sms_keyword_backfill_runs_guard();
comment on table public.sms_keyword_backfill_runs is
  'Append-only record of each run of sms_keyword_backfill_hashes: who ran it, the key id and the count. No number, no hash. Written only by that function.';

-- The hashes the application hands a command, as a set: [{"key_id": "k1", "hash": "<64 hex>"}, ...]. Internal helper: no API role calls it.
create or replace function public.sms_phone_hash_set(p_hashes jsonb)
returns table (h_key_id text, h_hash bytea)
language plpgsql
immutable
set search_path = pg_catalog, pg_temp
as $$
declare
  e jsonb;
begin
  if p_hashes is null then
    return;
  end if;
  if pg_catalog.jsonb_typeof(p_hashes) <> 'array' then
    raise exception 'phone hashes must be an array' using errcode = '22023';
  end if;
  for e in select * from pg_catalog.jsonb_array_elements(p_hashes) loop
    if pg_catalog.jsonb_typeof(e) <> 'object' or (e ->> 'key_id') is null or (e ->> 'key_id') !~ '^[a-z0-9_-]{1,32}$'
       or (e ->> 'hash') is null or (e ->> 'hash') !~ '^[0-9a-f]{64}$' then
      raise exception 'malformed phone hash' using errcode = '22023';
    end if;
    h_key_id := e ->> 'key_id';
    h_hash := pg_catalog.decode(e ->> 'hash', 'hex');
    return next;
  end loop;
end;
$$;
revoke all privileges on function public.sms_phone_hash_set(jsonb) from public, anon, authenticated, service_role;

create or replace function public.resolve_approved_studio_sms_sender(
  p_studio_id uuid
)
returns table (messaging_service_sid text, phone_number text)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select s.messaging_service_sid, s.phone_number
    from public.studio_sms_senders s
    join public.studio_sms_sender_campaign_bindings b
      on b.sender_id = s.id
     and b.studio_id = s.studio_id
   where s.studio_id = p_studio_id
     and s.status = 'active'
     and s.phone_number is not null
     and s.messaging_service_sid is not null
     and b.campaign_status = 'verified'
     and b.phone_number = s.phone_number
     and b.messaging_service_sid = s.messaging_service_sid;
$$;

comment on function public.resolve_approved_studio_sms_sender(uuid) is
  'HON-93. The APPROVED sender a studio''s outbound SMS must leave from: its messaging_service_sid AND its number. Approved = status active AND the sender''s 0229 campaign binding is verified for the same number and Messaging Service. Zero rows means no approved sender; this function never falls back, and only an allowlisted, unpaused studio then texts from Hone''s shared number (decided in the application). Returns a set so a broken one-live-sender invariant surfaces as ambiguity. service_role only.';

-- Supabase's ALTER DEFAULT PRIVILEGES grants EXECUTE to anon, authenticated AND
-- service_role at function-create time; every one is revoked by name first.
revoke execute on function public.resolve_approved_studio_sms_sender(uuid) from public;
revoke execute on function public.resolve_approved_studio_sms_sender(uuid) from anon;
revoke execute on function public.resolve_approved_studio_sms_sender(uuid) from authenticated;
revoke execute on function public.resolve_approved_studio_sms_sender(uuid) from service_role;
grant execute on function public.resolve_approved_studio_sms_sender(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- The ledger commands, replaced (0410 is not hosted, so they are replaced here, not edited there). Each takes the plaintext number as before
-- (the consent and client tables still need it) PLUS, when the application hashes, the hashes. Called WITHOUT hashes (p_phone_hashes null) a
-- command behaves exactly as 0410 did on plaintext rows; the application never calls them that way (tests pin it), and the contract migration
-- removes that path. Called WITH hashes it matches a number by plaintext OR by (key id, hash) under any key in the keyring, so a STOP written
-- under k1 still blocks after k2 becomes the active key, and a START under k2 lifts it. New rows are written HASH-ONLY under the active key.
-- Nothing is ever re-written or copied under a new key (a copy would take a newer seq and could re-block a number a START had lifted).
-- FAIL CLOSED: when the table holds a hash under a key id that is not in the keyring the caller passed, the reader says `keyring_gap` and the
-- writers raise, so no text is sent and no keyword is dropped while a key is missing.
-- ---------------------------------------------------------------------------
drop function if exists public.sms_send_permission_facts(uuid, text, timestamptz);
drop function if exists public.record_sms_keyword(text, text, text, text);
drop function if exists public.record_sms_provider_stop(text, text);
drop function if exists public.sms_stop_event_state(text);

create or replace function public.sms_send_permission_facts(
  p_studio_id     uuid,
  p_phone         text,
  p_row_stop_at   timestamptz default null,
  p_phone_hashes  jsonb default null,
  p_key_ids       text[] default null
) returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  -- DEPLOY SKEW (fail closed). A caller that passes no hashes (the pre-hash application, after a roll-back) would read a hash-only STOP as
  -- "no STOP" and text someone who said STOP. Once the ledger holds a hashed row, a hash-less read RAISES; the old application turns a read
  -- error into "do not send".
  if p_phone_hashes is null and exists (select 1 from public.sms_keyword_events g where g.phone_hash is not null) then
    raise exception 'sms_send_permission_facts: the ledger holds hashed rows; a read without hashes is refused' using errcode = '55000';
  end if;
  return (
  with v as (select public.sms_normalized_phone(coalesce(p_phone, '')) as phone),
       h as (select x.h_key_id, x.h_hash from public.sms_phone_hash_set(p_phone_hashes) x),
       -- this phone's keyword events: a plaintext row, or a hashed row under any key the caller holds
       ev as (select s.* from public.sms_keyword_events s, v
               where v.phone is not null
                 and (s.phone_e164 = v.phone
                      or exists (select 1 from h where h.h_key_id = s.hash_key_id and h.h_hash = s.phone_hash))),
       u as (select max(s.occurred_at) as unknown_stop_at from ev s where s.sender_e164 is null and s.kind = 'stop')
  select jsonb_build_object(
    'phone', v.phone,
    'withdrawn', p_studio_id is not null and v.phone is not null and exists (
      select 1 from public.clients withdrawn
       where withdrawn.sms_opted_out_at is not null
         and withdrawn.sms_opt_out_source is distinct from 'twilio_stop'
         and withdrawn.sms_phone = v.phone
    ),
    -- fail closed: hashes were asked for, and the table holds a row under a key the caller does not have (or no key list was passed)
    'keyring_gap', coalesce(p_phone_hashes is not null and (
      p_key_ids is null
      or exists (select 1 from public.sms_keyword_events g where g.hash_key_id is not null and g.hash_key_id <> all (p_key_ids))), false),
    -- HON-93: a ledger STOP for this phone carries exactly the row stamp's time (milliseconds: the STOP route stamps the event's own time,
    -- which JavaScript holds to the millisecond). Decided HERE, never on JavaScript times. FALSE when no stamp was passed or no STOP matches:
    -- an unexplained stamp then stands. A STOP with no MessageSid stamps the request time, so it is unexplained too.
    'stamp_explained', coalesce(p_row_stop_at is not null and (exists (
      select 1 from ev s
       where s.kind = 'stop'
         and pg_catalog.date_trunc('milliseconds', s.occurred_at) = pg_catalog.date_trunc('milliseconds', p_row_stop_at)
    -- or the route stamped it while this STOP's ledger write had failed, and a retry has since recorded it
    ) or exists (
      select 1 from public.sms_stop_holds hd join ev s on s.kind = 'stop' and s.message_sid = hd.message_sid
       where pg_catalog.date_trunc('milliseconds', hd.held_at) = pg_catalog.date_trunc('milliseconds', p_row_stop_at)
    )), false),
    'purposes', coalesce((
      select jsonb_agg(distinct e.purpose::text)
        from public.sms_consent_events e join public.sms_client_consent_bindings b on b.event_id = e.id and b.client_id = e.client_id
       where v.phone is not null and e.studio_id = p_studio_id and e.phone_e164 = v.phone
    ), '[]'::jsonb),
    'consents', coalesce((
      select jsonb_agg(jsonb_build_object(
               'purpose', c.purpose, 'last_at', c.last_at, 'last_verified_at', c.last_verified_at,
               -- a verified consent later than the latest unknown-sender STOP (microseconds; a tie is not later)
               'verified_after_unknown_stop', coalesce(c.last_verified_at > (select u.unknown_stop_at from u), false),
               -- a verified consent later than the client row's Twilio-STOP stamp
               'verified_after_row_stamp', coalesce(c.last_verified_at > p_row_stop_at, false)))
        from (
          select e.purpose::text as purpose, max(e.created_at) as last_at,
                 max(e.created_at) filter (where e.phone_verified_at is not null) as last_verified_at
            from public.sms_consent_events e join public.sms_client_consent_bindings b on b.event_id = e.id and b.client_id = e.client_id
           where v.phone is not null and e.studio_id = p_studio_id and e.phone_e164 = v.phone
           group by e.purpose
        ) c
    ), '[]'::jsonb),
    'unworded_consent', exists (
      select 1 from public.clients c
       where v.phone is not null and c.studio_id = p_studio_id and c.sms_consent_at is not null
         and public.sms_normalized_phone(c.phone) = v.phone
    ),
    'keywords', coalesce((
      select jsonb_agg(jsonb_build_object(
               'sender', k.sender_e164, 'last_stop_at', k.last_stop_at, 'last_start_at', k.last_start_at,
               -- the pair's latest STOP has no later START, by SEQUENCE
               'stop_stands', k.stop_seq is not null and (k.start_seq is null or k.start_seq < k.stop_seq),
               -- a START on this sender later than the client row's stamp (microseconds; a tie is not later)
               'start_after_row_stamp', coalesce(k.last_start_at > p_row_stop_at, false)))
        from (
          select s.sender_e164,
                 max(s.seq) filter (where s.kind = 'stop')          as stop_seq,
                 max(s.seq) filter (where s.kind = 'start')         as start_seq,
                 max(s.occurred_at) filter (where s.kind = 'stop')  as last_stop_at,
                 max(s.occurred_at) filter (where s.kind = 'start') as last_start_at
            from ev s
           group by s.sender_e164
        ) k
    ), '[]'::jsonb)
    -- a STOP whose ledger write failed, held on a row with this number and not yet recorded, stands as an
    -- unknown-sender STOP (no START lifts it until the ledger records its MessageSid).
    || coalesce((
      select jsonb_agg(jsonb_build_object(
               'sender', null, 'last_stop_at', hh.held_at, 'last_start_at', null, 'stop_stands', true, 'start_after_row_stamp', false))
        from (
          select hd.message_sid, max(hd.held_at) as held_at
            from public.sms_stop_holds hd
            left join public.clients c on c.id = hd.client_id
            left join public.new_client_waitlist_entries w on w.id = hd.entry_id
           where v.phone is not null
             and public.sms_normalized_phone(coalesce(c.phone, w.phone)) = v.phone
             and not exists (select 1 from public.sms_keyword_events k where k.kind = 'stop' and k.message_sid = hd.message_sid)
           group by hd.message_sid
        ) hh
    ), '[]'::jsonb)
  )
  from v
  );
end;
$$;

create or replace function public.record_sms_keyword(
  p_sender        text,
  p_phone         text,
  p_kind          text,
  p_message_sid   text,
  p_phone_hashes  jsonb default null,
  p_active_key_id text default null,
  p_key_ids       text[] default null
) returns text
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_phone  text := public.sms_normalized_phone(coalesce(p_phone, ''));
  v_sender text := public.sms_normalized_phone(coalesce(p_sender, ''));
  v_sid    text := nullif(p_message_sid, '');
  v_hashed boolean := p_phone_hashes is not null;
  v_hash   bytea;
  v_stop_seq  bigint;
  v_start_seq bigint;
  v_rows   integer;
begin
  if p_kind is null or p_kind not in ('stop', 'start') then
    raise exception 'record_sms_keyword: kind is stop or start' using errcode = '22023';
  end if;
  if v_sid is not null and v_sid !~ '^[A-Za-z0-9]{2,64}$' then
    raise exception 'record_sms_keyword: not a message id' using errcode = '22023';
  end if;
  -- BEFORE the receipt: a refusal here must leave no receipt, or the provider's retry would be answered 'duplicate' and the keyword lost.
  -- A hash-less write once the ledger holds hashed rows is the pre-hash application after a roll-back: refuse (the route answers 500 and the
  -- provider retries once the new application is back), rather than write a plaintext number or lose the keyword.
  if not v_hashed and exists (select 1 from public.sms_keyword_events g where g.phone_hash is not null) then
    raise exception 'record_sms_keyword: the ledger holds hashed rows; a write without hashes is refused' using errcode = '55000';
  end if;
  if v_hashed then
    if p_active_key_id is null or p_key_ids is null or not (p_active_key_id = any (p_key_ids)) then
      raise exception 'record_sms_keyword: no active key in the keyring' using errcode = '22023';
    end if;
    if exists (select 1 from public.sms_keyword_events g where g.hash_key_id is not null and g.hash_key_id <> all (p_key_ids)) then
      raise exception 'record_sms_keyword: the ledger holds a hash under a key that is not in the keyring' using errcode = '55000';
    end if;
    if v_phone is not null then
      select x.h_hash into v_hash from public.sms_phone_hash_set(p_phone_hashes) x where x.h_key_id = p_active_key_id;
      if v_hash is null then
        raise exception 'record_sms_keyword: no hash of the number under the active key' using errcode = '22023';
      end if;
    end if;
  end if;
  -- RECEIPT-LEVEL DEDUP. Every inbound keyword's MessageSid is remembered, including one that changes nothing (a
  -- START with nothing to restore, an unusable number). A retry of a known MessageSid is ALWAYS a duplicate, so a lost response to a
  -- no-op START, followed by a STOP and then a provider retry of that old START, cannot restore texting.
  if v_sid is not null then
    insert into public.sms_inbound_receipts (message_sid, kind) values (v_sid, p_kind) on conflict (message_sid) do nothing;
    get diagnostics v_rows = row_count;
    if v_rows = 0 then
      return 'duplicate';
    end if;
  end if;
  if v_phone is null then
    return case when p_kind = 'stop' then 'nothing_to_stop' else 'noop' end;
  end if;
  if p_kind = 'start' then
    if v_sender is null then
      return 'noop';
    end if;
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('sms_keyword:' || v_phone, 0));
    -- STOP and START are per sending number (owner decision, 11 Dec 2026, replacing the 7 Dec phone-wide rule): the START lifts something only
    -- when THIS sender's latest STOP for the phone is later, by sequence, than this sender's latest START. A STOP to another number is that
    -- number's to lift, and an unknown-sender STOP is never lifted by START, so neither is counted.
    select max(k.seq) filter (where k.kind = 'stop' and k.sender_e164 = v_sender),
           max(k.seq) filter (where k.kind = 'start' and k.sender_e164 = v_sender)
      into v_stop_seq, v_start_seq
      from public.sms_keyword_events k
     where k.phone_e164 = v_phone
        or exists (select 1 from public.sms_phone_hash_set(p_phone_hashes) h where h.h_key_id = k.hash_key_id and h.h_hash = k.phone_hash);
    if v_stop_seq is null or (v_start_seq is not null and v_start_seq > v_stop_seq) then
      return 'noop';
    end if;
  else
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('sms_keyword:' || v_phone, 0));
  end if;
  if v_hashed then
    insert into public.sms_keyword_events (sender_e164, phone_e164, phone_hash, hash_key_id, kind, source, message_sid)
    values (v_sender, null, v_hash, p_active_key_id, p_kind, 'twilio_inbound', v_sid)
    on conflict (message_sid) do nothing;
  else
    insert into public.sms_keyword_events (sender_e164, phone_e164, kind, source, message_sid)
    values (v_sender, v_phone, p_kind, 'twilio_inbound', v_sid)
    on conflict (message_sid) do nothing;
  end if;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    return 'duplicate';
  end if;
  return case when p_kind = 'stop' then 'recorded' else 'restored' end;
end;
$$;

create or replace function public.record_sms_provider_stop(
  p_sender        text,
  p_phone         text,
  p_phone_hashes  jsonb default null,
  p_active_key_id text default null,
  p_key_ids       text[] default null
) returns text
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_phone  text := public.sms_normalized_phone(coalesce(p_phone, ''));
  v_sender text := public.sms_normalized_phone(coalesce(p_sender, ''));
  v_hashed boolean := p_phone_hashes is not null;
  v_hash   bytea;
  v_stop_seq  bigint;
  v_start_seq bigint;
begin
  if v_phone is null then
    return 'nothing_to_stop';
  end if;
  if not v_hashed and exists (select 1 from public.sms_keyword_events g where g.phone_hash is not null) then
    raise exception 'record_sms_provider_stop: the ledger holds hashed rows; a write without hashes is refused' using errcode = '55000';
  end if;
  if v_hashed then
    if p_active_key_id is null or p_key_ids is null or not (p_active_key_id = any (p_key_ids)) then
      raise exception 'record_sms_provider_stop: no active key in the keyring' using errcode = '22023';
    end if;
    if exists (select 1 from public.sms_keyword_events g where g.hash_key_id is not null and g.hash_key_id <> all (p_key_ids)) then
      raise exception 'record_sms_provider_stop: the ledger holds a hash under a key that is not in the keyring' using errcode = '55000';
    end if;
    select x.h_hash into v_hash from public.sms_phone_hash_set(p_phone_hashes) x where x.h_key_id = p_active_key_id;
    if v_hash is null then
      raise exception 'record_sms_provider_stop: no hash of the number under the active key' using errcode = '22023';
    end if;
  end if;
  -- The same phone-wide lock as record_sms_keyword, so a provider STOP and an inbound STOP or START for this phone never interleave.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('sms_keyword:' || v_phone, 0));
  select max(k.seq) filter (where k.kind = 'stop'), max(k.seq) filter (where k.kind = 'start')
    into v_stop_seq, v_start_seq
    from public.sms_keyword_events k
   where k.sender_e164 is not distinct from v_sender
     and (k.phone_e164 = v_phone
          or exists (select 1 from public.sms_phone_hash_set(p_phone_hashes) h where h.h_key_id = k.hash_key_id and h.h_hash = k.phone_hash));
  -- Standing: by sequence within the pair. No consent lifts any STOP, so none makes a standing provider STOP stale.
  if v_stop_seq is not null and (v_start_seq is null or v_start_seq < v_stop_seq) then
    return 'already_stopped';
  end if;
  if v_hashed then
    insert into public.sms_keyword_events (sender_e164, phone_e164, phone_hash, hash_key_id, kind, source, message_sid)
    values (v_sender, null, v_hash, p_active_key_id, 'stop', 'provider_21610', null);
  else
    insert into public.sms_keyword_events (sender_e164, phone_e164, kind, source, message_sid)
    values (v_sender, v_phone, 'stop', 'provider_21610', null);
  end if;
  return 'recorded';
end;
$$;

-- The inbound route stamps client and waitlist rows with the ledger STOP's OWN time, and skips the stamps when that STOP has already been
-- lifted by a later START on the same sender. `lifted` compares the number by plaintext, by the same stored hash, or (STOP under one key, START
-- under another) by the caller's hashes, which name the same phone under every key.
create or replace function public.sms_stop_event_state(
  p_message_sid   text,
  p_phone_hashes  jsonb default null,
  p_phone         text default null
) returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select jsonb_build_object(
           'occurred_at', s.occurred_at,
           'lifted', s.sender_e164 is not null and exists (
             select 1 from public.sms_keyword_events k
              where k.kind = 'start' and k.sender_e164 = s.sender_e164 and k.seq > s.seq
                and ((s.phone_e164 is not null and k.phone_e164 = s.phone_e164)
                     or (s.phone_hash is not null and k.hash_key_id = s.hash_key_id and k.phone_hash = s.phone_hash)
                     -- the caller's own phone (its hashes under every key, and, during the transition, its plaintext) names BOTH rows,
                     -- so a plaintext STOP followed by a hashed START (or the reverse) reads as lifted exactly
                     or ((exists (select 1 from public.sms_phone_hash_set(p_phone_hashes) a where a.h_key_id = s.hash_key_id and a.h_hash = s.phone_hash)
                          or (s.phone_e164 is not null and s.phone_e164 = public.sms_normalized_phone(coalesce(p_phone, ''))))
                         and (exists (select 1 from public.sms_phone_hash_set(p_phone_hashes) b where b.h_key_id = k.hash_key_id and b.h_hash = k.phone_hash)
                              or (k.phone_e164 is not null and k.phone_e164 = public.sms_normalized_phone(coalesce(p_phone, ''))))))))
    from public.sms_keyword_events s
   where s.message_sid = p_message_sid and s.kind = 'stop';
$$;

-- THE ONE-TIME BACKFILL WRITER. Fills the hash and key id of rows that still have none, from [{"id": uuid, "hash": hex}], KEEPING the plaintext
-- (the contract migration is what drops it). The guard above lets exactly this UPDATE through while the transaction-local flag is on. Rows that
-- already carry a hash, or have no plaintext, are skipped, never overwritten. Records who ran it. Returns the number of rows filled.
create or replace function public.sms_keyword_backfill_hashes(
  p_rows   jsonb,
  p_key_id text,
  p_ran_by text
) returns integer
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  r       jsonb;
  v_n     integer := 0;
  v_one   integer;
begin
  if p_ran_by is null or char_length(p_ran_by) not between 1 and 80 then
    raise exception 'sms_keyword_backfill_hashes: say who is running it' using errcode = '22023';
  end if;
  if p_key_id is null or p_key_id !~ '^[a-z0-9_-]{1,32}$' then
    raise exception 'sms_keyword_backfill_hashes: key id' using errcode = '22023';
  end if;
  if p_rows is null or pg_catalog.jsonb_typeof(p_rows) <> 'array' then
    raise exception 'sms_keyword_backfill_hashes: rows must be an array' using errcode = '22023';
  end if;
  perform pg_catalog.set_config('hone.sms_keyword_backfill', 'on', true);
  for r in select * from pg_catalog.jsonb_array_elements(p_rows) loop
    if pg_catalog.jsonb_typeof(r) <> 'object' or (r ->> 'hash') is null or (r ->> 'hash') !~ '^[0-9a-f]{64}$'
       or (r ->> 'id') is null or (r ->> 'id') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      perform pg_catalog.set_config('hone.sms_keyword_backfill', 'off', true);
      raise exception 'sms_keyword_backfill_hashes: malformed row' using errcode = '22023';
    end if;
    update public.sms_keyword_events
       set phone_hash = pg_catalog.decode(r ->> 'hash', 'hex'), hash_key_id = p_key_id
     where id = (r ->> 'id')::uuid and phone_hash is null and hash_key_id is null and phone_e164 is not null;
    get diagnostics v_one = row_count;
    v_n := v_n + v_one;
  end loop;
  perform pg_catalog.set_config('hone.sms_keyword_backfill', 'off', true);
  insert into public.sms_keyword_backfill_runs (ran_by, db_user, key_id, rows_filled)
  values (p_ran_by, session_user::text, p_key_id, v_n);
  return v_n;
end;
$$;

-- The verification counts the contract gate reads: how many rows are plaintext-only, hash-only or both, and per key. Counts only, never a number.
create or replace function public.sms_keyword_backfill_counts()
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select jsonb_build_object(
    'total',          count(*),
    'plaintext_only', count(*) filter (where phone_e164 is not null and phone_hash is null),
    'hash_only',      count(*) filter (where phone_e164 is null and phone_hash is not null),
    'both',           count(*) filter (where phone_e164 is not null and phone_hash is not null),
    'by_key',         coalesce((select jsonb_object_agg(x.hash_key_id, x.n)
                                  from (select hash_key_id, count(*) as n from public.sms_keyword_events where hash_key_id is not null group by hash_key_id) x),
                               '{}'::jsonb))
    from public.sms_keyword_events;
$$;

-- Supabase's ALTER DEFAULT PRIVILEGES grants EXECUTE to anon, authenticated AND service_role at function-create time; every one is revoked by
-- name first, then service_role alone is granted.
revoke execute on function public.sms_send_permission_facts(uuid, text, timestamptz, jsonb, text[]) from public;
revoke execute on function public.sms_send_permission_facts(uuid, text, timestamptz, jsonb, text[]) from anon;
revoke execute on function public.sms_send_permission_facts(uuid, text, timestamptz, jsonb, text[]) from authenticated;
revoke execute on function public.sms_send_permission_facts(uuid, text, timestamptz, jsonb, text[]) from service_role;
grant execute on function public.sms_send_permission_facts(uuid, text, timestamptz, jsonb, text[]) to service_role;
revoke execute on function public.record_sms_keyword(text, text, text, text, jsonb, text, text[]) from public;
revoke execute on function public.record_sms_keyword(text, text, text, text, jsonb, text, text[]) from anon;
revoke execute on function public.record_sms_keyword(text, text, text, text, jsonb, text, text[]) from authenticated;
revoke execute on function public.record_sms_keyword(text, text, text, text, jsonb, text, text[]) from service_role;
grant execute on function public.record_sms_keyword(text, text, text, text, jsonb, text, text[]) to service_role;
revoke execute on function public.record_sms_provider_stop(text, text, jsonb, text, text[]) from public;
revoke execute on function public.record_sms_provider_stop(text, text, jsonb, text, text[]) from anon;
revoke execute on function public.record_sms_provider_stop(text, text, jsonb, text, text[]) from authenticated;
revoke execute on function public.record_sms_provider_stop(text, text, jsonb, text, text[]) from service_role;
grant execute on function public.record_sms_provider_stop(text, text, jsonb, text, text[]) to service_role;
revoke execute on function public.sms_stop_event_state(text, jsonb, text) from public;
revoke execute on function public.sms_stop_event_state(text, jsonb, text) from anon;
revoke execute on function public.sms_stop_event_state(text, jsonb, text) from authenticated;
revoke execute on function public.sms_stop_event_state(text, jsonb, text) from service_role;
grant execute on function public.sms_stop_event_state(text, jsonb, text) to service_role;
revoke execute on function public.sms_keyword_backfill_hashes(jsonb, text, text) from public;
revoke execute on function public.sms_keyword_backfill_hashes(jsonb, text, text) from anon;
revoke execute on function public.sms_keyword_backfill_hashes(jsonb, text, text) from authenticated;
revoke execute on function public.sms_keyword_backfill_hashes(jsonb, text, text) from service_role;
grant execute on function public.sms_keyword_backfill_hashes(jsonb, text, text) to service_role;
revoke execute on function public.sms_keyword_backfill_counts() from public;
revoke execute on function public.sms_keyword_backfill_counts() from anon;
revoke execute on function public.sms_keyword_backfill_counts() from authenticated;
revoke execute on function public.sms_keyword_backfill_counts() from service_role;
grant execute on function public.sms_keyword_backfill_counts() to service_role;

comment on function public.sms_send_permission_facts(uuid, text, timestamptz, jsonb, text[]) is
  'The ONE reader of the consent and STOP/START ledgers for one (studio, phone). With hashes it matches the keyword ledger by plaintext or by (key id, hash) under any key in the keyring, reports keyring_gap (fail closed) when a row is hashed under a key the caller lacks, and stamp_explained. service_role only.';
comment on function public.record_sms_keyword(text, text, text, text, jsonb, text, text[]) is
  'Records one inbound STOP or START for (sender, phone). With hashes the row is written hash-only under the active key and matched across all keys; refuses (raises) when the keyring does not cover the ledger. service_role only.';
comment on function public.record_sms_provider_stop(text, text, jsonb, text, text[]) is
  'Records the provider''s own block (Twilio 21610) as a STOP on (sender, phone), idempotently; hash-only under the active key when hashes are passed. service_role only.';
comment on function public.sms_stop_event_state(text, jsonb, text) is
  'For the STOP with this MessageSid: its time and whether a later START on the same sender lifted it, across keys when hashes are passed. service_role only.';
comment on function public.sms_keyword_backfill_hashes(jsonb, text, text) is
  'ONE-TIME operator backfill: fills the hash and key id of ledger rows that have none, keeping the plaintext; records who ran it. Never overwrites a hash. service_role only.';
comment on function public.sms_keyword_backfill_counts() is
  'Counts only (plaintext-only, hash-only, both, per key) for the contract gate. No number. service_role only.';

comment on table public.sms_keyword_events is
  'Platform-owned, append-only ledger of inbound STOP and START, keyed (sender E.164, client phone). From 0423 the phone is kept as a keyed hash (phone_hash + hash_key_id), written hash-only; plaintext phone_e164 remains only on rows not yet backfilled and is dropped by a later migration. The sender is a studio''s own number, so a row can identify the studio a person stopped; it is personal data. sender NULL = a STOP whose sender is unknown (legacy backfill or an unusable To) and blocks every number. Written only by record_sms_keyword, record_sms_provider_stop and the one-time backfill; read only by sms_send_permission_facts (service_role). Survives client erasure and studio closure by design.';

commit;
