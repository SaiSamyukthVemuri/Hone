-- ===========================================================================
-- 0427: HON-93 studio SMS pause, and STOPs on Hone's shared number carried to every sender.
-- ===========================================================================
--
-- 1. STUDIO SMS PAUSE (operator control, audited).
--    Sam chose ONE Hone Twilio account with a Messaging Service and approved number per studio. If one studio's traffic draws a
--    carrier or Twilio complaint, operations must stop THAT studio's texts at once, without a deploy, and the record must say who did
--    it and why. HONE_SMS_STUDIO_ALLOWLIST (#1998) can do the first part only after a redeploy, and records no actor.
--
--    studio_sms_pause_events is an append-only history (pause / resume, actor, reason, time). The current state is the latest event.
--    set_studio_sms_pause(...) is the only writer (service_role only). resolve_approved_studio_sms_sender (0423) is redefined to
--    return NO sender for a paused studio, so every send path that resolves the studio's sender (appointment confirmations and
--    reminders, waitlist invitations and join acknowledgements) sends nothing for it from the next statement on. Other studios are
--    untouched. The 0229 campaign binding is NOT used for this: it records what the provider reported, has no actor, and a provider
--    sync would overwrite a hand-written status.
--
-- 2. SHARED-NUMBER STOPS BLOCK EVERY SENDER.
--    #1941 keys STOP and START per sender: a STOP to number X blocks every number, and a START to a number lifts that number only (Sam,
--    7 Dec 2026). Before per-studio senders, every text left from Hone's shared number, which is no studio's own sender. When a studio
--    moves to its own number, a START to that number would lift a STOP the client sent to the shared number. sms_send_permission_facts is redefined so a keyword event whose sender is NOT any studio's own number (any
--    studio_sms_senders row, live or released, by phone_number or claimed_phone_number) is reported with sender NULL: an
--    unknown-sender STOP, which blocks every sender (lib/sms/consent-ledger.ts stopBlocks). Sam's rule (4 Dec 2026) for those holds:
--    no START lifts an unknown-sender STOP (only a later verified consent to the studio does), so for such a number stop_stands is
--    simply "a STOP exists"; a START to the shared number cannot restore texts from a studio's own number. Fail closed: a number Hone
--    does not know as a studio's own is never treated as "a different sender". Every other key and value is unchanged from 0426
--    (0423's body plus last_version).
--
-- 3. PLATFORM NUMBERS (Privacy addendum D.1, finding 1). The classification in 2 is computed at read time. If Hone's shared number
--    (or its Messaging Service) later became a studio's own sender, its earlier STOPs would flip from "blocks every sender" to "that
--    studio only". sms_platform_numbers lists Hone's own sending identities (no real number is seeded here: an operator registers them
--    with scripts/sms-platform-number.mjs). A trigger on studio_sms_senders refuses any claim, adoption or finalize that would give a
--    studio a listed number or Messaging Service, and the facts in 2 treat a listed number as non-studio whatever else holds it.
--
-- STUDIO DELETION (finding 2). Sender rows are deleted with their studio (0191 cascade). A STOP sent to a deleted studio's former
-- number is then no studio's number, so it reads as an unknown-sender STOP and blocks every studio. Over-suppression, the safe
-- direction; documented in docs/runbooks/sms-account-suspension.md.
--
-- PRIVILEGES. The table and the helper are revoked from public, anon, authenticated AND service_role by name. EXECUTE on the writer
-- and the state reader, and on the two redefined functions, is revoked from all four by name and granted back to service_role only.
-- ===========================================================================

begin;
set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1a. The pause history
-- ---------------------------------------------------------------------------
create table public.studio_sms_pause_events (
  id         bigint      generated always as identity primary key,
  studio_id  uuid        not null references public.studios (id) on delete cascade,
  action     text        not null check (action in ('paused', 'resumed')),
  -- Why: free text from the operator. Never a client name, a phone number or a message body (the runbook says so).
  reason     text        not null check (char_length(btrim(reason)) between 3 and 500),
  -- Who: the operator's handle as typed, plus the database role that ran the command.
  actor      text        not null check (char_length(btrim(actor)) between 1 and 80),
  -- session_user, not current_user: inside the definer writer current_user is the function owner, not the caller.
  db_user    text        not null default session_user,
  created_at timestamptz not null default pg_catalog.clock_timestamp()
);

create index studio_sms_pause_events_studio_latest on public.studio_sms_pause_events (studio_id, id desc);

alter table public.studio_sms_pause_events enable row level security;
alter table public.studio_sms_pause_events force row level security;
revoke all on public.studio_sms_pause_events from public, anon, authenticated, service_role;

-- Append-only. A row leaves only when its studio is deleted (the cascade), never by hand.
create or replace function public.studio_sms_pause_events_guard()
returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_op = 'DELETE' and not exists (select 1 from public.studios s where s.id = old.studio_id) then
    return old;
  end if;
  raise exception 'studio_sms_pause_events is append-only' using errcode = 'check_violation';
end;
$$;
revoke all privileges on function public.studio_sms_pause_events_guard() from public, anon, authenticated, service_role;

create trigger studio_sms_pause_events_row_guard before update or delete on public.studio_sms_pause_events
  for each row execute function public.studio_sms_pause_events_guard();
create trigger studio_sms_pause_events_truncate_guard before truncate on public.studio_sms_pause_events
  for each statement execute function public.studio_sms_pause_events_guard();

comment on table public.studio_sms_pause_events is
  'HON-93 (0427). Append-only history of operator pauses and resumes of one studio''s SMS: action, reason, actor, database role, time. The latest event is the current state; no event means not paused. Written only by set_studio_sms_pause. No client data.';

-- ---------------------------------------------------------------------------
-- 1b. Internal helper: is this studio paused now? No API role calls it.
-- ---------------------------------------------------------------------------
create or replace function public.studio_sms_paused(p_studio_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select coalesce((
    select e.action = 'paused'
      from public.studio_sms_pause_events e
     where e.studio_id = p_studio_id
     order by e.id desc
     limit 1
  ), false);
$$;
revoke execute on function public.studio_sms_paused(uuid) from public;
revoke execute on function public.studio_sms_paused(uuid) from anon;
revoke execute on function public.studio_sms_paused(uuid) from authenticated;
revoke execute on function public.studio_sms_paused(uuid) from service_role;

-- ---------------------------------------------------------------------------
-- 1c. The only writer
-- ---------------------------------------------------------------------------
create or replace function public.set_studio_sms_pause(
  p_studio_id uuid,
  p_pause     boolean,
  p_actor     text,
  p_reason    text
) returns text
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '5s'
as $$
declare
  v_paused boolean;
begin
  if p_studio_id is null or p_pause is null
     or p_actor is null or char_length(btrim(p_actor)) not between 1 and 80
     or p_reason is null or char_length(btrim(p_reason)) not between 3 and 500 then
    return 'invalid_input';
  end if;
  if not exists (select 1 from public.studios s where s.id = p_studio_id) then
    return 'studio_not_found';
  end if;

  -- One change per studio at a time, so two operators cannot both read "not paused" and write two pauses.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('studio_sms_pause:' || p_studio_id::text, 0));

  v_paused := public.studio_sms_paused(p_studio_id);
  if p_pause and v_paused then
    return 'already_paused';
  end if;
  if not p_pause and not v_paused then
    return 'already_resumed';
  end if;

  insert into public.studio_sms_pause_events (studio_id, action, reason, actor)
  values (p_studio_id, case when p_pause then 'paused' else 'resumed' end, btrim(p_reason), btrim(p_actor));

  return case when p_pause then 'paused' else 'resumed' end;
end;
$$;
revoke execute on function public.set_studio_sms_pause(uuid, boolean, text, text) from public;
revoke execute on function public.set_studio_sms_pause(uuid, boolean, text, text) from anon;
revoke execute on function public.set_studio_sms_pause(uuid, boolean, text, text) from authenticated;
revoke execute on function public.set_studio_sms_pause(uuid, boolean, text, text) from service_role;
grant execute on function public.set_studio_sms_pause(uuid, boolean, text, text) to service_role;

comment on function public.set_studio_sms_pause(uuid, boolean, text, text) is
  'HON-93 (0427). Pause (p_pause true) or resume one studio''s SMS, with the operator''s handle and a reason. Appends one studio_sms_pause_events row. Returns paused | resumed | already_paused | already_resumed | studio_not_found | invalid_input. A paused studio resolves no approved sender (resolve_approved_studio_sms_sender), so it sends no SMS. service_role only.';

-- ---------------------------------------------------------------------------
-- 1d. The state reader (operator script and runbook)
-- ---------------------------------------------------------------------------
create or replace function public.studio_sms_pause_state(p_studio_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select jsonb_build_object(
    'paused', coalesce(e.action = 'paused', false),
    'since', e.created_at,
    'actor', e.actor,
    'reason', e.reason)
    from (select 1) one
    left join lateral (
      select x.action, x.created_at, x.actor, x.reason
        from public.studio_sms_pause_events x
       where x.studio_id = p_studio_id
       order by x.id desc
       limit 1
    ) e on true;
$$;
revoke execute on function public.studio_sms_pause_state(uuid) from public;
revoke execute on function public.studio_sms_pause_state(uuid) from anon;
revoke execute on function public.studio_sms_pause_state(uuid) from authenticated;
revoke execute on function public.studio_sms_pause_state(uuid) from service_role;
grant execute on function public.studio_sms_pause_state(uuid) to service_role;

comment on function public.studio_sms_pause_state(uuid) is
  'HON-93 (0427). One studio''s current SMS pause state: paused, and the latest event''s time, actor and reason (nulls when never paused). service_role only.';

-- ---------------------------------------------------------------------------
-- 1e. 0423's resolver, redefined: a paused studio has no approved sender
-- ---------------------------------------------------------------------------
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
     and b.messaging_service_sid = s.messaging_service_sid
     -- 0427: an operator pause (set_studio_sms_pause) takes the sender away until resumed.
     and not public.studio_sms_paused(p_studio_id);
$$;

comment on function public.resolve_approved_studio_sms_sender(uuid) is
  'HON-93. The APPROVED sender a studio''s outbound SMS must leave from: its messaging_service_sid AND its number. Approved = status active AND the sender''s 0229 campaign binding is verified for the same number and Messaging Service AND (0427) the studio is not paused by an operator. Zero rows means no approved sender; this function never falls back, and only an allowlisted, unpaused studio then texts from Hone''s shared number (decided in the application). Returns a set so a broken one-live-sender invariant surfaces as ambiguity. service_role only.';

revoke execute on function public.resolve_approved_studio_sms_sender(uuid) from public;
revoke execute on function public.resolve_approved_studio_sms_sender(uuid) from anon;
revoke execute on function public.resolve_approved_studio_sms_sender(uuid) from authenticated;
revoke execute on function public.resolve_approved_studio_sms_sender(uuid) from service_role;
grant execute on function public.resolve_approved_studio_sms_sender(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 3. Hone's own sending identities (platform numbers): never a studio's sender
-- ---------------------------------------------------------------------------
create table public.sms_platform_numbers (
  id                    bigint      generated always as identity primary key,
  -- Hone's own number (E.164), or null when only the Messaging Service is listed.
  phone_e164            text        unique check (phone_e164 is null or phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  -- ONE canonical spelling (MG + lowercase hex; Privacy addendum I.1): every comparison is case-blind, and the list holds no duplicates by case.
  messaging_service_sid text        unique check (messaging_service_sid is null or messaging_service_sid ~ '^MG[0-9a-f]{32}$'),
  actor                 text        not null check (char_length(btrim(actor)) between 1 and 80),
  db_user               text        not null default session_user,
  created_at            timestamptz not null default pg_catalog.clock_timestamp(),
  constraint sms_platform_numbers_something check (phone_e164 is not null or messaging_service_sid is not null)
);
alter table public.sms_platform_numbers enable row level security;
alter table public.sms_platform_numbers force row level security;
revoke all on public.sms_platform_numbers from public, anon, authenticated, service_role;

-- Append-only: removing a row would let a studio claim Hone's number and reopen the hole this closes.
create or replace function public.sms_platform_numbers_guard()
returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  raise exception 'sms_platform_numbers is append-only' using errcode = 'check_violation';
end;
$$;
revoke all privileges on function public.sms_platform_numbers_guard() from public, anon, authenticated, service_role;
create trigger sms_platform_numbers_row_guard before update or delete on public.sms_platform_numbers
  for each row execute function public.sms_platform_numbers_guard();
create trigger sms_platform_numbers_truncate_guard before truncate on public.sms_platform_numbers
  for each statement execute function public.sms_platform_numbers_guard();

comment on table public.sms_platform_numbers is
  'HON-93 (0427). Hone''s own sending identities (the shared number and its Messaging Service). Never a studio sender: a trigger on studio_sms_senders refuses them, and sms_send_permission_facts treats a STOP to a listed number as an unknown-sender STOP. Append-only; written only by register_sms_platform_number.';

create or replace function public.register_sms_platform_number(
  p_phone_e164            text,
  p_messaging_service_sid text,
  p_actor                 text
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '5s'
as $$
declare
  v_phone_new   boolean;
  v_service_new boolean;
  v_added       text[] := array[]::text[];
  v_mg          text;
  v_held        boolean;
begin
  if (p_phone_e164 is null and p_messaging_service_sid is null)
     or (p_phone_e164 is not null and p_phone_e164 !~ '^\+[1-9][0-9]{7,14}$')
     or (p_messaging_service_sid is not null and p_messaging_service_sid !~ '^MG[0-9a-fA-F]{32}$')
     or p_actor is null or char_length(btrim(p_actor)) not between 1 and 80 then
    return jsonb_build_object('result', 'invalid_input', 'added', '[]'::jsonb);
  end if;
  -- The canonical spelling of the Messaging Service id: MG + lowercase hex, whatever case the operator typed.
  v_mg := case when p_messaging_service_sid is null then null else 'MG' || lower(substr(p_messaging_service_sid, 3)) end;
  -- One registration at a time (an operator command): two concurrent calls cannot both see an identity as new.
  lock table public.sms_platform_numbers in share row exclusive mode;
  -- EACH supplied identity is checked on its own: a known service never hides a new number, or the reverse, so every STOP to any of
  -- Hone's own identities counts as a shared-sender STOP.
  v_phone_new := p_phone_e164 is not null and not exists (
    select 1 from public.sms_platform_numbers x where x.phone_e164 = p_phone_e164);
  v_service_new := p_messaging_service_sid is not null and not exists (
    select 1 from public.sms_platform_numbers x where x.messaging_service_sid = v_mg);
  -- Whether a studio sender that is not released holds ANY supplied identity, on EVERY call: a repeat registration must not report
  -- success while a studio still holds the identity, or the launch gate clears wrongly (Codex P2 4819484468).
  v_held := exists (
    select 1 from public.studio_sms_senders ss
     where ss.status <> 'released'
       and ((p_phone_e164 is not null and (ss.phone_number = p_phone_e164 or ss.claimed_phone_number = p_phone_e164))
            or (v_mg is not null and lower(ss.messaging_service_sid) = lower(v_mg))));
  if not v_phone_new and not v_service_new then
    return jsonb_build_object(
      'result', case when v_held then 'registered_held_by_studio' else 'already_registered' end,
      'added', '[]'::jsonb);
  end if;
  -- Append-only: one row carrying exactly the identities not yet listed.
  insert into public.sms_platform_numbers (phone_e164, messaging_service_sid, actor)
  values (case when v_phone_new then p_phone_e164 end, case when v_service_new then v_mg end, btrim(p_actor));
  if v_phone_new then v_added := array_append(v_added, 'phone'::text); end if;
  if v_service_new then v_added := array_append(v_added, 'messaging_service'::text); end if;
  -- Registered even when a studio sender already holds it: the facts then treat it as non-studio, which only widens a STOP.
  return jsonb_build_object(
    'result', case when v_held then 'registered_held_by_studio' else 'registered' end,
    'added', to_jsonb(v_added));
end;
$$;
revoke execute on function public.register_sms_platform_number(text, text, text) from public;
revoke execute on function public.register_sms_platform_number(text, text, text) from anon;
revoke execute on function public.register_sms_platform_number(text, text, text) from authenticated;
revoke execute on function public.register_sms_platform_number(text, text, text) from service_role;
grant execute on function public.register_sms_platform_number(text, text, text) to service_role;

comment on function public.register_sms_platform_number(text, text, text) is
  'HON-93 (0427). List one of Hone''s own sending identities (number and/or Messaging Service). Appends every supplied identity not yet listed. Returns {result: registered | registered_held_by_studio | already_registered | invalid_input, added: [phone, messaging_service]}; already_registered only when every supplied identity is listed and no studio sender that is not released holds any of them; otherwise registered_held_by_studio, on a first call or a repeat. service_role only.';

-- The refusal for every writer of studio_sms_senders: the 0191 claim, adoption, provisioning finalize, anything later.
create or replace function public.studio_sms_senders_refuse_platform_number()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  if exists (
    select 1 from public.sms_platform_numbers x
     where (x.phone_e164 is not null and x.phone_e164 in (new.claimed_phone_number, new.phone_number))
        -- Case-blind (Privacy addendum I.1): studio_sms_senders accepts either case, so the same id in the other case is still refused.
        or (x.messaging_service_sid is not null and lower(x.messaging_service_sid) = lower(new.messaging_service_sid))
  ) then
    raise exception 'sms_platform_number: Hone''s own sending identity cannot be a studio sender' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
revoke all privileges on function public.studio_sms_senders_refuse_platform_number() from public, anon, authenticated, service_role;
create trigger studio_sms_senders_refuse_platform_number
  before insert or update of claimed_phone_number, phone_number, messaging_service_sid on public.studio_sms_senders
  for each row execute function public.studio_sms_senders_refuse_platform_number();

-- ---------------------------------------------------------------------------
-- 2. 0426's facts, redefined: a keyword event on a number that is no studio's own sender is an unknown-sender event
-- ---------------------------------------------------------------------------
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
       -- 0427: whether each event's sender is some studio's own number (any sender row, live or released). Hone's shared number is not,
       -- so its STOPs become unknown-sender STOPs: they block every sender and no START lifts them.
       evk as (select s.*,
                      s.sender_e164 is not null and exists (
                        select 1 from public.studio_sms_senders ss
                         where ss.phone_number = s.sender_e164 or ss.claimed_phone_number = s.sender_e164)
                      -- a listed platform number is never a studio's own, whoever holds a row for it
                      and not exists (select 1 from public.sms_platform_numbers x where x.phone_e164 = s.sender_e164) as studio_sender
                 from ev s),
       u as (select max(s.occurred_at) as unknown_stop_at from evk s where not s.studio_sender and s.kind = 'stop')
  select jsonb_build_object(
    'phone', v.phone,
    -- fail closed: hashes were asked for, and the table holds a row under a key the caller does not have (or no key list was passed)
    'keyring_gap', coalesce(p_phone_hashes is not null and (
      p_key_ids is null
      or exists (select 1 from public.sms_keyword_events g where g.hash_key_id is not null and g.hash_key_id <> all (p_key_ids))), false),
    -- HON-93: a ledger STOP for this phone carries exactly the row stamp's time (milliseconds: the STOP route stamps the event's own time,
    -- which JavaScript holds to the millisecond). Decided HERE, never on JavaScript times. FALSE when no stamp was passed or no STOP matches:
    -- an unexplained stamp then stands. A STOP with no MessageSid stamps the request time, so it is unexplained too.
    'stamp_explained', coalesce(p_row_stop_at is not null and exists (
      select 1 from ev s
       where s.kind = 'stop'
         and pg_catalog.date_trunc('milliseconds', s.occurred_at) = pg_catalog.date_trunc('milliseconds', p_row_stop_at)
    ), false),
    'purposes', coalesce((
      select jsonb_agg(distinct e.purpose::text)
        from public.sms_consent_events e
       where v.phone is not null and e.studio_id = p_studio_id and e.phone_e164 = v.phone
    ), '[]'::jsonb),
    'consents', coalesce((
      select jsonb_agg(jsonb_build_object(
               'purpose', c.purpose, 'last_at', c.last_at, 'last_verified_at', c.last_verified_at,
               -- a verified consent later than the latest unknown-sender STOP (microseconds; a tie is not later)
               'verified_after_unknown_stop', coalesce(c.last_verified_at > (select u.unknown_stop_at from u), false),
               -- a verified consent later than the client row's Twilio-STOP stamp
               'verified_after_row_stamp', coalesce(c.last_verified_at > p_row_stop_at, false),
               -- HON-93 0426: the wording version of this purpose's LATEST consent row (the application decides renewal)
               'last_version', c.last_version))
        from (
          select e.purpose::text as purpose, max(e.created_at) as last_at,
                 max(e.created_at) filter (where e.phone_verified_at is not null) as last_verified_at,
                 (pg_catalog.array_agg(e.wording_version order by e.created_at desc, e.id desc))[1] as last_version
            from public.sms_consent_events e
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
               -- 0427: NULL unless the number is some studio's own sender
               'sender', case when k.studio_sender then k.sender_e164 end,
               'last_stop_at', k.last_stop_at, 'last_start_at', k.last_start_at,
               -- the pair's latest STOP has no later START, by SEQUENCE. 0427: on a number that is no studio's own sender, any STOP stands
               -- (an unknown-sender STOP is never lifted by a START).
               'stop_stands', k.stop_seq is not null and (not k.studio_sender or k.start_seq is null or k.start_seq < k.stop_seq),
               -- a START on this sender later than the client row's stamp (microseconds; a tie is not later)
               'start_after_row_stamp', coalesce(k.last_start_at > p_row_stop_at, false)))
        from (
          select s.sender_e164,
                 bool_and(s.studio_sender)                         as studio_sender,
                 max(s.seq) filter (where s.kind = 'stop')          as stop_seq,
                 max(s.seq) filter (where s.kind = 'start')         as start_seq,
                 max(s.occurred_at) filter (where s.kind = 'stop')  as last_stop_at,
                 max(s.occurred_at) filter (where s.kind = 'start') as last_start_at
            from evk s
           group by s.sender_e164
        ) k
    ), '[]'::jsonb)
  )
  from v
  );
end;
$$;

revoke execute on function public.sms_send_permission_facts(uuid, text, timestamptz, jsonb, text[]) from public;
revoke execute on function public.sms_send_permission_facts(uuid, text, timestamptz, jsonb, text[]) from anon;
revoke execute on function public.sms_send_permission_facts(uuid, text, timestamptz, jsonb, text[]) from authenticated;
revoke execute on function public.sms_send_permission_facts(uuid, text, timestamptz, jsonb, text[]) from service_role;
grant execute on function public.sms_send_permission_facts(uuid, text, timestamptz, jsonb, text[]) to service_role;

comment on function public.sms_send_permission_facts(uuid, text, timestamptz, jsonb, text[]) is
  'The ONE reader of the consent and STOP/START ledgers for one (studio, phone). With hashes it matches the keyword ledger by plaintext or by (key id, hash) under any key in the keyring, reports keyring_gap (fail closed) when a row is hashed under a key the caller lacks, and stamp_explained. From 0427 a keyword event on a number that is no studio''s own sender (Hone''s shared number) is reported with sender null, so its STOP blocks every sender. service_role only.';

-- ---------------------------------------------------------------------------
-- In-file self-check
-- ---------------------------------------------------------------------------
do $$
declare
  v_role text;
  v_fn   text;
  v_tbl  text;
begin
  foreach v_fn in array array[
    'public.set_studio_sms_pause(uuid, boolean, text, text)',
    'public.studio_sms_pause_state(uuid)',
    'public.register_sms_platform_number(text, text, text)',
    'public.resolve_approved_studio_sms_sender(uuid)',
    'public.sms_send_permission_facts(uuid, text, timestamptz, jsonb, text[])'] loop
    foreach v_role in array array['anon', 'authenticated'] loop
      if has_function_privilege(v_role, v_fn, 'execute') then
        raise exception '0427 self-check: % can execute %', v_role, v_fn using errcode = 'check_violation';
      end if;
    end loop;
    if not has_function_privilege('service_role', v_fn, 'execute') then
      raise exception '0427 self-check: service_role cannot execute %', v_fn using errcode = 'check_violation';
    end if;
  end loop;
  foreach v_fn in array array[
    'public.studio_sms_paused(uuid)',
    'public.studio_sms_pause_events_guard()',
    'public.sms_platform_numbers_guard()',
    'public.studio_sms_senders_refuse_platform_number()'] loop
    foreach v_role in array array['anon', 'authenticated', 'service_role'] loop
      if has_function_privilege(v_role, v_fn, 'execute') then
        raise exception '0427 self-check: % can execute %', v_role, v_fn using errcode = 'check_violation';
      end if;
    end loop;
  end loop;
  foreach v_tbl in array array['public.studio_sms_pause_events', 'public.sms_platform_numbers'] loop
    foreach v_role in array array['anon', 'authenticated', 'service_role'] loop
      if has_table_privilege(v_role, v_tbl, 'select, insert, update, delete, truncate, references, trigger') then
        raise exception '0427 self-check: % holds a privilege on %', v_role, v_tbl using errcode = 'check_violation';
      end if;
    end loop;
  end loop;
end $$;

commit;
