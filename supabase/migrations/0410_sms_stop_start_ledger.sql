-- ===========================================================================
-- 0410: STOP AND START ARE FACTS ABOUT A (SENDER NUMBER, CLIENT PHONE) PAIR (texting self-serve PR1)
-- ===========================================================================
--
-- The problem. An inbound STOP stamps sms_opted_out_at on the client and waitlist rows that carry the number at that moment, and 0211
-- makes that stamp terminal. Nothing records the NUMBER, the sender it arrived on, or a later START, so START cannot be honoured.
--
-- The owner's rule (4 Dec 2026, D2):
--   * STOP immediately blocks further SMS to that phone and suppresses already-scheduled reminders.
--   * START restores texting ONLY for the same sender number, from the same client phone, and only for purposes the client previously
--     agreed to with that studio (0409's ledger). No elapsed-time reset (the 0369 draft's ten-minute rule is dropped). START never
--     creates consent.
--
-- What this adds.
--   1. sms_keyword_events: an append-only ledger of inbound STOP / START keyed (sender E.164, client phone E.164), with the time and the
--      provider's MessageSid (unique, so a Twilio retry of the same message is a no-op). Platform-owned: it survives client erasure and
--      studio closure by design (deleting it would text someone who said STOP). RLS forced, no policy, every privilege revoked.
--   2. record_sms_keyword: the ONE writer (definer, service_role only). A STOP with no usable sender is still recorded (sender NULL) and
--      blocks every sender; a START is recorded only when it lifts something for its own sender (otherwise nothing is written).
--   3. sms_send_permission_facts(studio, phone): the ONE reader (definer, service_role only). For ONE phone it returns the purposes the
--      studio holds a worded consent for (0409), whether a client of the studio at that number holds only an OLD unworded consent on its
--      row (clients.sms_consent_at: not sendable, needs a fresh opt-in), and, per sender, the latest STOP and START. The verdict over those facts is a pure TypeScript function
--      (lib/sms/consent-ledger.ts); it is not decided here. There is no listing path.
--   3b. sms_stop_holds: when the ledger write of an inbound STOP fails, the route holds every client and waitlist row
--      with that number under the STOP's MessageSid. The facts report each hold whose MessageSid the ledger has not recorded as a standing
--      unknown-sender STOP, so the person stays blocked whatever stamp their rows already carry; once a retry records that MessageSid, the
--      ledger STOP decides and a later START lifts it. A hold names rows, never a number. Written only by record_sms_stop_holds.
--   4. A ONE-TIME backfill of existing Twilio-STOP opt-outs (clients and waitlist entries), sender NULL, so the ledger knows every STOP
--      the rows know. A practitioner-recorded withdrawal is the studio's record and is NOT copied; it stays terminal on its row.
--
-- How the verdict reads the facts (owner decision, 7 Dec 2026, replacing the 4 Dec per-sender scope; pinned by tests/lib/sms/consent-ledger.test.ts
-- and the 0409/0410 DB test):
--   a STOP to ANY sender blocks every text to that phone from every sender, queued reminders included. START restores ONLY the number
--   that received it: after a STOP to X, a START to X lifts X, and Y stays blocked until the phone sends START to Y. A STOP whose sender is
--   unknown (the legacy shared-number STOPs backfilled here, an unusable To, a 21610 through a Messaging Service) blocks every sender until
--   its scope is resolved: no START lifts it, and no 0409 consent row does either (a consent names the studio, not the sending number).
--   A row-only Twilio-STOP stamp from the old route counts as one of these. Today every text goes from the one Hone-wide sender.
--   5. An owner-recorded waitlist attestation (0208, source 'practitioner') carries no wording and no version, so (owner decision) it is no longer
--      sendable: claim_waitlist_invitation_sms reports its consent as absent. The rows are not changed.
--
-- Ported from the local 0369 draft: the table shape, the definer-only access, the backfill and the self-check. NOT ported: the ten-minute
-- window, delete-on-START, and the consent-refusal triggers (STOP is now a gate at send time, so recording a consent never unblocks).
--
-- OWNERSHIP. Runs as the migration owner. Creates three tables, five functions and their guard triggers; reads clients and
-- new_client_waitlist_entries once for the backfill; changes no existing row.
-- ROLLBACK: supabase/rollbacks/0410_sms_stop_start_ledger.down.sql.
-- ===========================================================================
-- GUARD: a preamble refuses to run unless the hosted claim_waitlist_invitation_sms is exactly the 0207 body (md5 of prosrc 5587fb173ec2545d4aae77c06bc49f83).
-- ORDER: apply this BEFORE the application change ships
begin;
set local lock_timeout = '5s';

do $guard$
begin
  if not exists (select 1 from pg_catalog.pg_proc p
                  where p.oid = pg_catalog.to_regprocedure('public.claim_waitlist_invitation_sms(uuid,uuid)')
                    and pg_catalog.md5(p.prosrc) = '5587fb173ec2545d4aae77c06bc49f83') then
    raise exception '0410 refuses to run: claim_waitlist_invitation_sms is not the 0207 body';
  end if;
end
$guard$;

-- ---------------------------------------------------------------------------
-- 1. The ledger
-- ---------------------------------------------------------------------------
create table if not exists public.sms_keyword_events (
  id          uuid primary key default gen_random_uuid(),
  sender_e164 text check (sender_e164 is null or sender_e164 ~ '^\+[0123456789]{8,15}$'),
  phone_e164  text not null check (phone_e164 ~ '^\+[0123456789]{8,15}$'),
  kind        text not null check (kind in ('stop', 'start')),
  source      text not null check (source in ('twilio_inbound', 'legacy_row_opt_out', 'provider_21610')),
  message_sid text unique check (message_sid is null or message_sid ~ '^[A-Za-z0-9]{2,64}$'),
  -- ORDER IS THE SEQUENCE, never the clock. Two keywords can carry the same instant (one transaction, or two webhooks in the same
  -- microsecond, and certainly the same JavaScript millisecond): "a later START" means a higher seq within the (sender, phone) pair.
  seq         bigint generated always as identity unique,
  -- For display and for comparisons with OTHER tables (a consent after a STOP), decided in SQL at microsecond precision; a tie is not
  -- later (fail closed). clock_timestamp, not now(), so two keywords in one transaction still differ.
  occurred_at timestamptz not null default pg_catalog.clock_timestamp(),
  -- A START always names the sender it restores; only a STOP may have an unknown sender.
  constraint sms_keyword_events_start_sender_check check (kind = 'stop' or sender_e164 is not null),
  -- The backfill and the provider's own block (21610) are STOPs only.
  constraint sms_keyword_events_legacy_check check (source = 'twilio_inbound' or kind = 'stop')
);

create index if not exists sms_keyword_events_phone_idx on public.sms_keyword_events (phone_e164, sender_e164, occurred_at);

alter table public.sms_keyword_events enable row level security;
alter table public.sms_keyword_events force row level security;
revoke all on public.sms_keyword_events from public, anon, authenticated, service_role;

comment on table public.sms_keyword_events is
  'Platform-owned, append-only ledger of inbound STOP and START, keyed (sender E.164, client phone E.164). sender NULL = a STOP whose sender is unknown (legacy backfill or an unusable To). Written only by record_sms_keyword, read only by sms_send_permission_facts (service_role). Survives client erasure and studio closure by design.';

create or replace function public.sms_keyword_events_guard()
returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  raise exception 'sms_keyword_events is append-only' using errcode = 'check_violation';
end;
$$;

drop trigger if exists sms_keyword_events_row_guard on public.sms_keyword_events;
create trigger sms_keyword_events_row_guard before update or delete on public.sms_keyword_events
  for each row execute function public.sms_keyword_events_guard();
drop trigger if exists sms_keyword_events_truncate_guard on public.sms_keyword_events;
create trigger sms_keyword_events_truncate_guard before truncate on public.sms_keyword_events
  for each statement execute function public.sms_keyword_events_guard();

revoke all privileges on function public.sms_keyword_events_guard() from public, anon, authenticated, service_role;

-- Receipt-level dedup: one row per inbound keyword MessageSid, written by record_sms_keyword whether or not the keyword changed anything.
-- Not a state change and never read by the verdict.
create table if not exists public.sms_inbound_receipts (
  message_sid text primary key check (message_sid ~ '^[A-Za-z0-9]{2,64}$'),
  kind        text not null check (kind in ('stop', 'start')),
  received_at timestamptz not null default pg_catalog.clock_timestamp()
);
alter table public.sms_inbound_receipts enable row level security;
alter table public.sms_inbound_receipts force row level security;
revoke all on public.sms_inbound_receipts from public, anon, authenticated, service_role;
comment on table public.sms_inbound_receipts is
  'Platform-owned receipt log: the MessageSid of every inbound STOP / START, kept so a provider retry is always a duplicate, even of a keyword that changed nothing. Written only by record_sms_keyword. No policy; no API role reads or writes it.';
drop trigger if exists sms_inbound_receipts_row_guard on public.sms_inbound_receipts;
create trigger sms_inbound_receipts_row_guard before update or delete on public.sms_inbound_receipts
  for each row execute function public.sms_keyword_events_guard();
drop trigger if exists sms_inbound_receipts_truncate_guard on public.sms_inbound_receipts;
create trigger sms_inbound_receipts_truncate_guard before truncate on public.sms_inbound_receipts
  for each statement execute function public.sms_keyword_events_guard();

-- STOP HOLDS. A STOP whose ledger write failed must still block, even on a row that already carries an older (lifted)
-- STOP stamp, which 0211 keeps terminal. Keep each distinct fallback stamp time per MessageSid and held row because a retry can stamp
-- a row the first attempt could only hold. A hold stores no number and goes with its row on erasure. It stops counting when the ledger
-- holds a STOP with the same MessageSid.
create table if not exists public.sms_stop_holds (
  id          uuid primary key default gen_random_uuid(),
  message_sid text check (message_sid is null or message_sid ~ '^[A-Za-z0-9]{2,64}$'),
  -- the fallback attempt's stamp time explains a row stamp once the ledger records this MessageSid
  held_at     timestamptz not null,
  client_id   uuid references public.clients (id) on delete cascade,
  entry_id    uuid references public.new_client_waitlist_entries (id) on delete cascade,
  created_at  timestamptz not null default pg_catalog.clock_timestamp(),
  constraint sms_stop_holds_one_row_check check ((client_id is null) <> (entry_id is null)),
  constraint sms_stop_holds_client_unique unique (message_sid, client_id, held_at),
  constraint sms_stop_holds_entry_unique unique (message_sid, entry_id, held_at)
);
create index if not exists sms_stop_holds_client_idx on public.sms_stop_holds (client_id) where client_id is not null;
create index if not exists sms_stop_holds_entry_idx on public.sms_stop_holds (entry_id) where entry_id is not null;
create index if not exists sms_stop_holds_sid_idx on public.sms_stop_holds (message_sid);
alter table public.sms_stop_holds enable row level security;
alter table public.sms_stop_holds force row level security;
revoke all on public.sms_stop_holds from public, anon, authenticated, service_role;
comment on table public.sms_stop_holds is
  'Platform-owned: the client and waitlist rows an inbound STOP held while its ledger write failed. Counts as a standing unknown-sender STOP until the ledger records the same MessageSid. Stores no number. Written only by record_sms_stop_holds, read only by sms_send_permission_facts. No policy; no API role reads or writes it.';
-- Its own guard: the ledger's guard gains column-specific exceptions later (0423), which a hold row does not have.
create or replace function public.sms_stop_holds_guard()
returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  raise exception 'sms_stop_holds is never edited; a hold goes only with its row' using errcode = 'check_violation';
end;
$$;
revoke all privileges on function public.sms_stop_holds_guard() from public, anon, authenticated, service_role;
drop trigger if exists sms_stop_holds_row_guard on public.sms_stop_holds;
create trigger sms_stop_holds_row_guard before update on public.sms_stop_holds
  for each row execute function public.sms_stop_holds_guard();
drop trigger if exists sms_stop_holds_truncate_guard on public.sms_stop_holds;
create trigger sms_stop_holds_truncate_guard before truncate on public.sms_stop_holds
  for each statement execute function public.sms_stop_holds_guard();

-- ---------------------------------------------------------------------------
-- 2. The one writer
-- ---------------------------------------------------------------------------
-- The database twin of decideStop / decideStart (lib/sms/consent-ledger.ts); no clock decides anything.
--   STOP:  'recorded' | 'duplicate' (this MessageSid is already recorded: a provider retry) | 'nothing_to_stop' (no usable phone).
--   START: 'restored' (a known-sender STOP, to this sender or any other, is later than this sender's latest START, and is now lifted FOR
--          THIS SENDER ONLY) | 'duplicate' | 'noop' (no usable phone or sender, or nothing to lift for this sender: nothing is written, so
--          a repeated START leaves no event).
-- Numbers are normalized here with the one canonical law (sms_normalized_phone, 0199). A per-phone transaction lock serialises two
-- concurrent keywords for the same phone.
create or replace function public.record_sms_keyword(
  p_sender      text,
  p_phone       text,
  p_kind        text,
  p_message_sid text
) returns text
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_phone  text := public.sms_normalized_phone(coalesce(p_phone, ''));
  v_sender text := public.sms_normalized_phone(coalesce(p_sender, ''));
  v_sid    text := nullif(p_message_sid, '');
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
    -- STOP is phone-wide and START restores only this sender (owner decision, 7 Dec 2026): the START lifts something when ANY known-sender STOP for
    -- the phone is later, by sequence, than this sender's latest START. An unknown-sender STOP is never lifted by START, so it is not counted.
    select max(k.seq) filter (where k.kind = 'stop' and k.sender_e164 is not null),
           max(k.seq) filter (where k.kind = 'start' and k.sender_e164 = v_sender)
      into v_stop_seq, v_start_seq
      from public.sms_keyword_events k
     where k.phone_e164 = v_phone;
    if v_stop_seq is null or (v_start_seq is not null and v_start_seq > v_stop_seq) then
      return 'noop';
    end if;
  else
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('sms_keyword:' || v_phone, 0));
  end if;
  insert into public.sms_keyword_events (sender_e164, phone_e164, kind, source, message_sid)
  values (v_sender, v_phone, p_kind, 'twilio_inbound', v_sid)
  on conflict (message_sid) do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    return 'duplicate';
  end if;
  return case when p_kind = 'stop' then 'recorded' else 'restored' end;
end;
$$;

-- The fallback when record_sms_keyword fails for a STOP: holds the given client and waitlist rows under the STOP's MessageSid, at the time
-- the route stamps them with. Idempotent per (MessageSid, row, stamp time). Returns the number of holds written. Lifts nothing.
create or replace function public.record_sms_stop_holds(
  p_message_sid text,
  p_held_at     timestamptz,
  p_client_ids  uuid[],
  p_entry_ids   uuid[]
) returns integer
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_sid     text := nullif(p_message_sid, '');
  v_clients integer;
  v_entries integer;
begin
  if p_held_at is null then
    raise exception 'record_sms_stop_holds: a hold needs its stamp time' using errcode = '22023';
  end if;
  if v_sid is not null and v_sid !~ '^[A-Za-z0-9]{2,64}$' then
    raise exception 'record_sms_stop_holds: not a message id' using errcode = '22023';
  end if;
  insert into public.sms_stop_holds (message_sid, held_at, client_id)
  select v_sid, p_held_at, c.id from public.clients c where c.id = any (coalesce(p_client_ids, '{}'::uuid[]))
  on conflict do nothing;
  get diagnostics v_clients = row_count;
  insert into public.sms_stop_holds (message_sid, held_at, entry_id)
  select v_sid, p_held_at, w.id from public.new_client_waitlist_entries w where w.id = any (coalesce(p_entry_ids, '{}'::uuid[]))
  on conflict do nothing;
  get diagnostics v_entries = row_count;
  return v_clients + v_entries;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. The one reader: the facts for ONE (studio, phone). Never a list of numbers.
-- ---------------------------------------------------------------------------
-- { "phone": "+1...", "purposes": ["appointment_reminders", ...],
--   "consents": [ { "purpose": ..., "last_at": ts, "last_verified_at": ts | null } ],
--   "unworded_consent": true | false,
--   "keywords": [ { "sender": "+1..." | null, "last_stop_at": ts | null, "last_start_at": ts | null }, ... ] }
-- "phone" is null when the input is not addressable (then both lists are empty).
create or replace function public.sms_send_permission_facts(
  p_studio_id   uuid,
  p_phone       text,
  -- The client row's Twilio-STOP stamp, when the caller has one: compared HERE, at microsecond precision, so no ordering decision is
  -- made on JavaScript millisecond timestamps.
  p_row_stop_at timestamptz default null
) returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  with v as (select public.sms_normalized_phone(coalesce(p_phone, '')) as phone),
       u as (select max(s.occurred_at) as unknown_stop_at
               from public.sms_keyword_events s, v
              where v.phone is not null and s.phone_e164 = v.phone and s.sender_e164 is null and s.kind = 'stop')
  select jsonb_build_object(
    'phone', v.phone,
    'withdrawn', p_studio_id is not null and v.phone is not null and exists (
      select 1 from public.clients withdrawn
       where withdrawn.sms_opted_out_at is not null
         and withdrawn.sms_opt_out_source is distinct from 'twilio_stop'
         and withdrawn.sms_phone = v.phone
    ),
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
               'start_after_known_stops', coalesce(k.start_seq > k.latest_known_stop_seq, false),
               'stop_stands', k.stop_seq is not null and (k.start_seq is null or k.start_seq < k.stop_seq),
               -- a START on this sender later than the client row's stamp (microseconds; a tie is not later)
               'start_after_row_stamp', coalesce(k.last_start_at > p_row_stop_at, false),
               -- one of this sender's STOPs wrote the row stamp: the route stamps the STOP's own time, cut to milliseconds
               'stop_wrote_row_stamp', coalesce(k.wrote_row_stamp, false)))
        from (
          select s.sender_e164,
                 max(max(s.seq) filter (where s.kind = 'stop' and s.sender_e164 is not null)) over () as latest_known_stop_seq,
                 max(s.seq) filter (where s.kind = 'stop')          as stop_seq,
                 max(s.seq) filter (where s.kind = 'start')         as start_seq,
                 max(s.occurred_at) filter (where s.kind = 'stop')  as last_stop_at,
                 max(s.occurred_at) filter (where s.kind = 'start') as last_start_at,
                 -- or the route stamped it while this STOP's ledger write had failed: its hold carries the same MessageSid and stamp time
                 bool_or(s.kind = 'stop'
                         and (date_trunc('milliseconds', s.occurred_at) = date_trunc('milliseconds', p_row_stop_at)
                              or exists (select 1 from public.sms_stop_holds h
                                          where h.message_sid = s.message_sid
                                            and date_trunc('milliseconds', h.held_at) = date_trunc('milliseconds', p_row_stop_at)))) as wrote_row_stamp
            from public.sms_keyword_events s
           where v.phone is not null and s.phone_e164 = v.phone
           group by s.sender_e164
        ) k
    ), '[]'::jsonb)
    -- a STOP whose ledger write failed, held on a row with this number and not yet recorded, stands as an
    -- unknown-sender STOP (no START lifts it until the ledger records its MessageSid).
    || coalesce((
      select jsonb_agg(jsonb_build_object(
               'sender', null, 'last_stop_at', hh.held_at, 'last_start_at', null, 'stop_stands', true,
               'start_after_row_stamp', false, 'stop_wrote_row_stamp', false))
        from (
          select h.message_sid, max(h.held_at) as held_at
            from public.sms_stop_holds h
            left join public.clients c on c.id = h.client_id
            left join public.new_client_waitlist_entries w on w.id = h.entry_id
           where v.phone is not null
             and public.sms_normalized_phone(coalesce(c.phone, w.phone)) = v.phone
             and not exists (select 1 from public.sms_keyword_events k where k.kind = 'stop' and k.message_sid = h.message_sid)
           group by h.message_sid
        ) hh
    ), '[]'::jsonb)
  )
  from v;
$$;

-- The provider's own block (Twilio error 21610, an unsubscribed recipient): the carrier or Twilio already blocks this (sender, phone), so
-- Hone records it as a STOP on that sender, which only a START from that phone to that sender lifts. Idempotent while it stands: nothing
-- is written while the pair's latest STOP has no later START. A 21610 that arrives after a START is a fresh fact and writes a new STOP,
-- so the verdict blocks again instead of every later reminder failing at the provider. No consent lifts any STOP. A NULL sender (a
-- Messaging Service whose number is unknown) is kept as an unknown-sender STOP.
-- Returns 'recorded' | 'already_stopped' | 'nothing_to_stop' (no usable phone).
create or replace function public.record_sms_provider_stop(
  p_sender text,
  p_phone  text
) returns text
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_phone  text := public.sms_normalized_phone(coalesce(p_phone, ''));
  v_sender text := public.sms_normalized_phone(coalesce(p_sender, ''));
  v_stop_seq  bigint;
  v_start_seq bigint;
begin
  if v_phone is null then
    return 'nothing_to_stop';
  end if;
  -- The same phone-wide lock as record_sms_keyword, so a provider STOP and an inbound STOP or START for this phone never interleave.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('sms_keyword:' || v_phone, 0));
  select max(k.seq) filter (where k.kind = 'stop'), max(k.seq) filter (where k.kind = 'start')
    into v_stop_seq, v_start_seq
    from public.sms_keyword_events k
   where k.phone_e164 = v_phone and k.sender_e164 is not distinct from v_sender;
  -- Standing: by sequence within the pair.
  if v_stop_seq is not null and (v_start_seq is null or v_start_seq < v_stop_seq) then
    return 'already_stopped';
  end if;
  insert into public.sms_keyword_events (sender_e164, phone_e164, kind, source, message_sid)
  values (v_sender, v_phone, 'stop', 'provider_21610', null);
  return 'recorded';
end;
$$;

-- The inbound route stamps client and waitlist rows with the ledger STOP's OWN time (not a new time per Twilio retry), and skips the
-- stamps when that STOP has already been lifted by a later START on the same sender (a retry arriving after the person's START must not
-- leave a stamp newer than it). Returns { occurred_at, lifted } for the STOP with this MessageSid, or NULL when there is none.
create or replace function public.sms_stop_event_state(p_message_sid text)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select jsonb_build_object(
           'occurred_at', s.occurred_at,
           'lifted', s.sender_e164 is not null and exists (
             select 1 from public.sms_keyword_events k
              where k.kind = 'start' and k.phone_e164 = s.phone_e164 and k.sender_e164 = s.sender_e164
                and k.seq > s.seq))
    from public.sms_keyword_events s
   where s.message_sid = p_message_sid and s.kind = 'stop';
$$;

revoke all privileges on function public.sms_stop_event_state(text) from public, anon, authenticated, service_role;
grant execute on function public.sms_stop_event_state(text) to service_role;
comment on function public.sms_stop_event_state(text) is
  'For the STOP with this MessageSid: its time and whether a later START on the same sender lifted it. The inbound route stamps rows with that time, or not at all when lifted. Server path (service_role) only.';

revoke all privileges on function public.record_sms_provider_stop(text, text) from public, anon, authenticated, service_role;
grant execute on function public.record_sms_provider_stop(text, text) to service_role;
comment on function public.record_sms_provider_stop(text, text) is
  'Records the provider''s own block (Twilio 21610) as a STOP for (sender, phone), idempotently. Server path (service_role) only.';

revoke all privileges on function public.record_sms_stop_holds(text, timestamptz, uuid[], uuid[]) from public, anon, authenticated, service_role;
grant execute on function public.record_sms_stop_holds(text, timestamptz, uuid[], uuid[]) to service_role;
comment on function public.record_sms_stop_holds(text, timestamptz, uuid[], uuid[]) is
  'When an inbound STOP could not be recorded: holds the given client and waitlist rows under its MessageSid, so the number stays blocked until the ledger records that STOP. Lifts nothing. Server path (service_role) only.';

revoke all privileges on function public.record_sms_keyword(text, text, text, text) from public, anon, authenticated, service_role;
revoke all privileges on function public.sms_send_permission_facts(uuid, text, timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.record_sms_keyword(text, text, text, text) to service_role;
grant execute on function public.sms_send_permission_facts(uuid, text, timestamptz) to service_role;

comment on function public.record_sms_keyword(text, text, text, text) is
  'Records one inbound STOP or START for (sender, phone), idempotent on MessageSid. A STOP with no usable sender is kept with sender NULL; a START is written only when it lifts a standing STOP on that same sender. Never touches consent or any client or waitlist row. Server path (service_role) only.';
comment on function public.sms_send_permission_facts(uuid, text, timestamptz) is
  'The send-time facts for ONE studio and ONE phone: the consented purposes (0409) and, per sender, the latest STOP and START. The verdict is lib/sms/consent-ledger.ts. Server path (service_role) only; there is no listing function.';

-- ---------------------------------------------------------------------------
-- 4. ONE-TIME BACKFILL: existing Twilio-STOP opt-outs, one STOP per number and stamp time, oldest first, sender unknown. Every stamp
-- then has the STOP that explains it, so a later START that lifts them lifts every stamp, not only the latest.
-- ---------------------------------------------------------------------------
insert into public.sms_keyword_events (sender_e164, phone_e164, kind, source, message_sid, occurred_at)
select null, s.phone, 'stop', 'legacy_row_opt_out', null, s.t
  from (
    select public.sms_normalized_phone(c.phone) as phone, c.sms_opted_out_at as t
      from public.clients c
     where c.sms_opted_out_at is not null and c.sms_opt_out_source = 'twilio_stop' and c.phone is not null
    union all
    select public.sms_normalized_phone(w.phone), w.sms_opted_out_at
      from public.new_client_waitlist_entries w
     where w.sms_opted_out_at is not null and w.sms_opt_out_source = 'twilio_stop' and w.phone is not null
  ) s
 where s.phone is not null
   and not exists (select 1 from public.sms_keyword_events k
                    where k.phone_e164 = s.phone and k.source = 'legacy_row_opt_out' and k.occurred_at = s.t)
 group by s.phone, s.t
 order by s.t, s.phone;

-- ---------------------------------------------------------------------------
-- 5. Waitlist invitation texts: an owner attestation without wording is not sendable.
-- ---------------------------------------------------------------------------
-- 0207's body, byte for byte, with ONE change: the entry's consent is read as absent unless it carries a wording version (only 0208's
-- 'practitioner' attestations lack one; the evidence check makes version-less self-recorded consent impossible). The application then
-- skips with no_consent, settles the ledger row and texts nothing; email is unaffected. The join acknowledgement (0210) already requires
-- a self-recorded consent and is unchanged. Grants are re-stated (create or replace keeps them).
create or replace function public.claim_waitlist_invitation_sms(
  p_studio_id     uuid,
  p_invitation_id uuid
) returns table (
  result             text,
  message_id         uuid,
  phone              text,
  sms_consent_at     timestamptz,
  sms_opted_out_at   timestamptz,
  mobile_verified_at timestamptz,
  expires_at         timestamptz
)
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_inv     record;
  v_entry   record;
  v_enabled boolean;
  v_id      uuid;
begin
  if p_studio_id is null or p_invitation_id is null then
    return query select 'invalid_input'::text, null::uuid, null::text,
      null::timestamptz, null::timestamptz, null::timestamptz, null::timestamptz;
    return;
  end if;

  -- FOR NO KEY UPDATE, held to commit (0207). Exclusive among claimers AND
  -- lifecycle commands (redeem, decline, release, expire, close all UPDATE
  -- this row): a mid-flight one is waited for and then seen, and one that
  -- arrives later waits for this claim. Claimers of one invitation run one at
  -- a time, so liveness and the clock below are decided while holding the
  -- only right to insert this invitation's row -- nothing can wait between
  -- that decision and the insert. 0206's FOR SHARE let two claimers decide at
  -- once; the second then waited at the unique index and, if the first rolled
  -- back after expiry, inserted without re-deciding. KEY SHARE (foreign-key
  -- checks) is not blocked.
  select i.id, i.entry_id, i.expires_at, i.redeemed_at, i.expired_at,
         i.released_at, i.declined_at, i.closed_at
    into v_inv
    from public.new_client_waitlist_invitations i
   where i.id = p_invitation_id
     and i.studio_id = p_studio_id
     for no key update;

  if not found then
    return query select 'not_found'::text, null::uuid, null::text,
      null::timestamptz, null::timestamptz, null::timestamptz, null::timestamptz;
    return;
  end if;

  -- The 0192 liveness predicate, plus 0201's closed_at, plus the clock: an
  -- invitation that has lapsed but not yet been swept is not live either.
  if v_inv.redeemed_at is not null or v_inv.expired_at is not null
     or v_inv.released_at is not null or v_inv.declined_at is not null
     or v_inv.closed_at is not null
     or v_inv.expires_at <= clock_timestamp() then
    return query select 'not_live'::text, null::uuid, null::text,
      null::timestamptz, null::timestamptz, null::timestamptz, null::timestamptz;
    return;
  end if;

  select s.send_waitlist_invitation_sms into v_enabled
    from public.studios s
   where s.id = p_studio_id;

  if v_enabled is distinct from true then
    return query select 'studio_disabled'::text, null::uuid, null::text,
      null::timestamptz, null::timestamptz, null::timestamptz, null::timestamptz;
    return;
  end if;

  select e.phone,
         case when e.sms_consent_text_version is null then null else e.sms_consent_at end as sms_consent_at,
         e.sms_opted_out_at, e.mobile_verified_at
    into v_entry
    from public.new_client_waitlist_entries e
   where e.id = v_inv.entry_id
     and e.studio_id = p_studio_id;

  if not found then
    return query select 'not_found'::text, null::uuid, null::text,
      null::timestamptz, null::timestamptz, null::timestamptz, null::timestamptz;
    return;
  end if;

  insert into public.sms_outbound_messages (studio_id, purpose, waitlist_invitation_id)
  values (p_studio_id, 'waitlist_invitation', p_invitation_id)
  on conflict (waitlist_invitation_id) where waitlist_invitation_id is not null
  do nothing
  returning id into v_id;

  if v_id is null then
    return query select 'already_claimed'::text, null::uuid, null::text,
      null::timestamptz, null::timestamptz, null::timestamptz, null::timestamptz;
    return;
  end if;

  return query select 'claimed'::text, v_id, v_entry.phone,
    v_entry.sms_consent_at, v_entry.sms_opted_out_at,
    v_entry.mobile_verified_at, v_inv.expires_at;
end;
$$;

revoke execute on function public.claim_waitlist_invitation_sms(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.claim_waitlist_invitation_sms(uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 6. In-file self-check
-- ---------------------------------------------------------------------------
do $$
declare
  v_fn text;
  v_role text;
  v_expected bigint;
begin
  foreach v_fn in array array['public.record_sms_keyword(text, text, text, text)', 'public.sms_send_permission_facts(uuid, text, timestamptz)',
                               'public.record_sms_provider_stop(text, text)', 'public.sms_stop_event_state(text)',
                               'public.record_sms_stop_holds(text, timestamptz, uuid[], uuid[])'] loop
    foreach v_role in array array['anon', 'authenticated'] loop
      if has_function_privilege(v_role, v_fn, 'execute') then
        raise exception '0410 self-check: % can execute %', v_role, v_fn using errcode = 'check_violation';
      end if;
    end loop;
    if not has_function_privilege('service_role', v_fn, 'execute') then
      raise exception '0410 self-check: service_role cannot execute %', v_fn using errcode = 'check_violation';
    end if;
  end loop;
  foreach v_role in array array['anon', 'authenticated', 'service_role'] loop
    if has_table_privilege(v_role, 'public.sms_keyword_events', 'select, insert, update, delete, truncate, references, trigger')
       or has_table_privilege(v_role, 'public.sms_inbound_receipts', 'select, insert, update, delete, truncate, references, trigger')
       or has_table_privilege(v_role, 'public.sms_stop_holds', 'select, insert, update, delete, truncate, references, trigger') then
      raise exception '0410 self-check: % holds a privilege on the keyword ledger, its receipts or its holds', v_role using errcode = 'check_violation';
    end if;
  end loop;
  select count(distinct (s.phone, s.t)) into v_expected
    from (
      select public.sms_normalized_phone(c.phone) as phone, c.sms_opted_out_at as t
        from public.clients c
       where c.sms_opted_out_at is not null and c.sms_opt_out_source = 'twilio_stop' and c.phone is not null
      union all
      select public.sms_normalized_phone(w.phone), w.sms_opted_out_at
        from public.new_client_waitlist_entries w
       where w.sms_opted_out_at is not null and w.sms_opt_out_source = 'twilio_stop' and w.phone is not null
    ) s
   where s.phone is not null;
  -- Section 4 writes one STOP per (number, stamp time), so the check counts the same pairs.
  if (select count(*) from public.sms_keyword_events where source = 'legacy_row_opt_out') <> v_expected then
    raise exception '0410 self-check: backfill row count differs from the distinct stopped (number, stamp time) pairs' using errcode = 'check_violation';
  end if;
end $$;

commit;
