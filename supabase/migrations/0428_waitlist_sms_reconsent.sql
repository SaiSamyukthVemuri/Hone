-- ===========================================================================
-- 0428: HON-93 waitlist text re-consent after a STOP (client-driven, phone-verified, one studio).
-- ===========================================================================
--
-- WHY. A STOP stops waitlist texts from the number it was sent to (per number, 0427; lib/sms/phone-suppression-lookup.ts). owner decision, 7 Dec 2026: a STOP stays suppressed; nothing
-- here lifts it. Only a real START (provider inbound, 0427 ledger) to a studio's number lifts that number's suppression, in the
-- application's sender-scoped read. A Verify code never restores consent and is never sent to a suppressed number.
--
-- WHAT THIS IS FOR. A signed link in a waitlist email opens a page that offers every client the same two choices, whatever the
-- number's STOP state (the page must never reveal a STOP): texts (text START to the studio's number, then confirm by a one-time code)
-- or email only. Each choice is recorded here as evidence of what the person chose and the exact wording they saw.
--
-- WRITTEN AGREEMENT NAMES THE STUDIO AND THE SENDING NUMBER (owner decision, 7 Dec 2026). Each texts agreement records the studio's approved sending
-- number at the moment it was given (sender_e164, read from 0427 resolve_approved_studio_sms_sender, never from the caller), and the stored
-- wording must contain that number.
--
-- WHAT IS STORED. Keyed hashes only (sms_keyword_events pattern, 0423): no phone number, no last four, no code, no provider payload.
-- waitlist_sms_reconsent_attempts records each code request (for the limits and the STOP watermark). waitlist_sms_reconsent_events
-- records each choice (texts, confirmed by code; or email only, from the signed link) with the exact wording and version. Both are
-- append-only and are deleted with their entry (erasure) or studio. The STOP ledger and every opt-out stamp are never written here.
--
-- WHAT IS READ BACK. waitlist_sms_reconsent_state answers {paused, nonce_used, email_only}: email_only is true when the entry's latest
-- choice is email only, and the waitlist send paths then skip the text (the invitation email goes regardless). No STOP fact is returned.
--
-- PRIVILEGES. Both tables: RLS forced, every privilege revoked from public, anon, authenticated and service_role. The internal assessor
-- and the guard: no EXECUTE for anyone. The six service_role functions are revoked from all four roles by name and granted back to
-- service_role only.
-- ===========================================================================
-- ORDER: deploy-first-compatible (the old and the new application both work whether or not this migration is in production; the receipt names the tests that prove it)

begin;

set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------
create table public.waitlist_sms_reconsent_attempts (
  id               bigint      generated always as identity primary key,
  studio_id        uuid        not null references public.studios(id) on delete cascade,
  entry_id         uuid        not null references public.new_client_waitlist_entries(id) on delete cascade,
  -- sha-256 of the link's one-time nonce: the per-link limit and single use. Never the nonce.
  nonce_hash       bytea       not null check (octet_length(nonce_hash) = 32),
  phone_hash       bytea       not null check (octet_length(phone_hash) = 32),
  hash_key_id      text        not null check (hash_key_id ~ '^[a-z0-9_-]{1,32}$'),
  -- the ledger's highest seq when the code was requested: a STOP above it is later than this request
  ledger_watermark bigint      not null check (ledger_watermark >= 0),
  created_at       timestamptz not null default pg_catalog.clock_timestamp()
);
create index waitlist_sms_reconsent_attempts_entry_idx on public.waitlist_sms_reconsent_attempts (entry_id, created_at);
create index waitlist_sms_reconsent_attempts_studio_idx on public.waitlist_sms_reconsent_attempts (studio_id, created_at);
create index waitlist_sms_reconsent_attempts_nonce_idx on public.waitlist_sms_reconsent_attempts (nonce_hash);

create table public.waitlist_sms_reconsent_events (
  id                  bigint      generated always as identity primary key,
  studio_id           uuid        not null references public.studios(id) on delete cascade,
  entry_id            uuid        not null references public.new_client_waitlist_entries(id) on delete cascade,
  -- one agreement per link: the link is single use once approved
  nonce_hash          bytea       not null unique check (octet_length(nonce_hash) = 32),
  phone_hash          bytea       not null check (octet_length(phone_hash) = 32),
  hash_key_id         text        not null check (hash_key_id ~ '^[a-z0-9_-]{1,32}$'),
  -- the studio's own sending number the agreement names (a business number, not the person's): the lift applies to texts from it only
  sender_e164         text        not null check (sender_e164 ~ '^\+[0123456789]{8,15}$'),
  wording_text        text        not null check (char_length(wording_text) between 1 and 4000),
  wording_version     text        not null check (wording_version ~ '^[a-z0-9_]{1,64}$'),
  -- texts: confirmed by a code to the number; email_only: chosen on the signed link (it only reduces texting)
  choice              text        not null default 'texts' check (choice in ('texts', 'email_only')),
  verification_method text        not null default 'sms_otp' check (verification_method in ('sms_otp', 'signed_link')),
  ledger_watermark    bigint      not null check (ledger_watermark >= 0),
  verified_at         timestamptz not null default pg_catalog.clock_timestamp(),
  check ((choice = 'texts') = (verification_method = 'sms_otp'))
);
create index waitlist_sms_reconsent_events_entry_idx on public.waitlist_sms_reconsent_events (studio_id, entry_id);

alter table public.waitlist_sms_reconsent_attempts enable row level security;
alter table public.waitlist_sms_reconsent_attempts force row level security;
alter table public.waitlist_sms_reconsent_events enable row level security;
alter table public.waitlist_sms_reconsent_events force row level security;
revoke all on public.waitlist_sms_reconsent_attempts from public, anon, authenticated, service_role;
revoke all on public.waitlist_sms_reconsent_events from public, anon, authenticated, service_role;

-- Append-only. A delete is allowed only once the entry or the studio is gone: the erasure cascade.
create or replace function public.waitlist_sms_reconsent_guard()
returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_op = 'DELETE' and (
       not exists (select 1 from public.new_client_waitlist_entries e where e.id = old.entry_id)
       or not exists (select 1 from public.studios s where s.id = old.studio_id)) then
    return old;
  end if;
  raise exception '% is append-only', tg_table_name using errcode = 'check_violation';
end;
$$;
revoke all privileges on function public.waitlist_sms_reconsent_guard() from public, anon, authenticated, service_role;

create trigger waitlist_sms_reconsent_attempts_row_guard before update or delete on public.waitlist_sms_reconsent_attempts
  for each row execute function public.waitlist_sms_reconsent_guard();
create trigger waitlist_sms_reconsent_attempts_truncate_guard before truncate on public.waitlist_sms_reconsent_attempts
  for each statement execute function public.waitlist_sms_reconsent_guard();
create trigger waitlist_sms_reconsent_events_row_guard before update or delete on public.waitlist_sms_reconsent_events
  for each row execute function public.waitlist_sms_reconsent_guard();
create trigger waitlist_sms_reconsent_events_truncate_guard before truncate on public.waitlist_sms_reconsent_events
  for each statement execute function public.waitlist_sms_reconsent_guard();

comment on table public.waitlist_sms_reconsent_attempts is
  'HON-93 (0428). One row per one-time code requested from a waitlist re-consent link: studio, entry, the link nonce''s sha-256, the number''s keyed hash and key id, and the STOP ledger''s highest seq at that moment. No number, no code. Append-only; deleted with its entry or studio. Written only by begin_waitlist_sms_reconsent.';
comment on table public.waitlist_sms_reconsent_events is
  'HON-93 (0428). A waitlist client''s choice for ONE studio''s waitlist: texts (confirmed by a code to the number on the entry, sms_otp) or email only (from the signed link, signed_link). The studio, its sending number then (sender_e164), the exact wording shown and version, the person''s number''s keyed hash, the ledger watermark and the time. Lifts no STOP (owner decision, 7 Dec 2026): only an inbound START does. The latest choice being email only stops that entry''s waitlist texts. Never read by the appointment verdict. Append-only; deleted with its entry or studio. Written only by record_waitlist_sms_reconsent and record_waitlist_sms_email_only.';

-- ---------------------------------------------------------------------------
-- 2. The assessor (internal: no EXECUTE for any API role)
-- ---------------------------------------------------------------------------
create or replace function public.waitlist_sms_reconsent_assess(
  p_studio_id    uuid,
  p_entry_id     uuid,
  p_phone_hashes jsonb,
  p_key_ids      text[]
) returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_phone text;
begin
  select public.sms_normalized_phone(coalesce(e.phone, '')) into v_phone
    from public.new_client_waitlist_entries e
   where e.id = p_entry_id and e.studio_id = p_studio_id;
  if not found or v_phone is null or p_phone_hashes is null or p_key_ids is null then
    return jsonb_build_object('entry_found', found and v_phone is not null, 'max_stop_seq', 0);
  end if;
  -- the latest STOP this number sent to any sender: a STOP above a code request's watermark wins over that request
  return jsonb_build_object(
    'entry_found', true,
    'max_stop_seq', coalesce((
      select max(s.seq)
        from public.sms_keyword_events s
       where s.kind = 'stop'
         and (s.phone_e164 = v_phone
              or exists (select 1 from public.sms_phone_hash_set(p_phone_hashes) h
                          where h.h_key_id = s.hash_key_id and h.h_hash = s.phone_hash))), 0));
end;
$$;
revoke all privileges on function public.waitlist_sms_reconsent_assess(uuid, uuid, jsonb, text[]) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Reads (service_role)
-- ---------------------------------------------------------------------------

-- The entry a re-consent link or email is about: its id and the number AS STORED (the application hashes it; nothing stores it here).
create or replace function public.waitlist_sms_reconsent_entry(
  p_studio_id     uuid,
  p_entry_id      uuid,
  p_invitation_id uuid
) returns table (entry_id uuid, phone text, sms_consent boolean)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select e.id, e.phone, e.sms_consent_at is not null
    from public.new_client_waitlist_entries e
   where e.studio_id = p_studio_id
     and ((p_entry_id is not null and p_invitation_id is null and e.id = p_entry_id)
          or (p_entry_id is null and p_invitation_id is not null and e.id = (
                select i.entry_id from public.new_client_waitlist_invitations i
                 where i.id = p_invitation_id and i.studio_id = p_studio_id)));
$$;

-- What the send paths, the email and the page need. Nothing here depends on whether the number sent STOP (owner decision, 7 Dec 2026: the page
-- must never reveal it). email_only: the entry's latest choice is email only.
create or replace function public.waitlist_sms_reconsent_state(
  p_studio_id  uuid,
  p_entry_id   uuid,
  p_nonce_hash bytea default null
) returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  return jsonb_build_object(
    'paused', public.studio_sms_paused(p_studio_id),
    'nonce_used', p_nonce_hash is not null and exists (
       select 1 from public.waitlist_sms_reconsent_events r where r.nonce_hash = p_nonce_hash),
    'email_only', coalesce((
       select r.choice = 'email_only'
         from public.waitlist_sms_reconsent_events r
        where r.studio_id = p_studio_id and r.entry_id = p_entry_id
        order by r.verified_at desc, r.id desc
        limit 1), false));
end;
$$;

-- What an inbound START to this number did to waitlist texts (owner decision, 7 Dec 2026: the START reply says exactly what happened). The studio
-- is the one holding exactly one ACTIVE sender with this number (as sms_help_studio_for_number). One row per open entry whose number
-- is the replying phone, matched here by sms_normalized_phone (the parity twin of normalizePhoneForSms) so PostgREST's row cap never
-- drops the sender's own entries; the application reads the STOP ledger itself. The entry's consent and row opt-out times
-- go to the application, which judges them with the one rule waitlist delivery uses (a START reply must say what delivery
-- will do). email_only: the entry's latest choice. No STOP fact.
create or replace function public.waitlist_start_reply_entries(
  p_sender text,
  p_phone  text
) returns table (studio_id uuid, phone text, sms_consent_at timestamptz, sms_opted_out_at timestamptz, email_only boolean,
                  entry_id uuid, sms_consent_text_version text)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select e.studio_id,
         e.phone,
         e.sms_consent_at,
         e.sms_opted_out_at,
         coalesce((
           select r.choice = 'email_only'
             from public.waitlist_sms_reconsent_events r
            where r.studio_id = e.studio_id and r.entry_id = e.id
            order by r.verified_at desc, r.id desc
            limit 1), false),
         e.id,
         e.sms_consent_text_version
    from public.new_client_waitlist_entries e
   where e.phone is not null
     and e.status not in ('removed', 'converted')
     and public.sms_normalized_phone(e.phone) = public.sms_normalized_phone(p_phone)
     and e.studio_id = (
           select (pg_catalog.array_agg(s.studio_id))[1]
             from public.studio_sms_senders s
            where s.phone_number = p_sender
              and s.status = 'active'
           having pg_catalog.count(*) = 1);
$$;

-- ---------------------------------------------------------------------------
-- 4. Writers (service_role)
-- ---------------------------------------------------------------------------

-- Before a code is sent. ok | used | paused | not_found | rate_limited | invalid_input. No answer depends on the number's STOP state:
-- the STOP check is the Verify start's own (application), and a refused number simply gets no code.
create or replace function public.begin_waitlist_sms_reconsent(
  p_studio_id     uuid,
  p_entry_id      uuid,
  p_phone_hashes  jsonb,
  p_key_ids       text[],
  p_active_key_id text,
  p_nonce_hash    bytea
) returns text
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '5s'
as $$
declare
  v_hash  bytea;
  v_mark  bigint;
  v_lock  bigint;
begin
  if p_studio_id is null or p_entry_id is null or p_nonce_hash is null or octet_length(p_nonce_hash) <> 32 or p_key_ids is null then
    return 'invalid_input';
  end if;
  select x.h_hash into v_hash from public.sms_phone_hash_set(p_phone_hashes) x where x.h_key_id = p_active_key_id;
  if v_hash is null then
    return 'invalid_input';
  end if;

  -- Waits for any STOP still being written, so the watermark below is final: nothing can later commit at or under it.
  lock table public.sms_keyword_events in share mode;
  perform 1 from public.new_client_waitlist_entries e where e.id = p_entry_id and e.studio_id = p_studio_id for update;
  if not found then
    return 'not_found';
  end if;

  if exists (select 1 from public.waitlist_sms_reconsent_events r where r.nonce_hash = p_nonce_hash) then
    return 'used';
  end if;
  if public.studio_sms_paused(p_studio_id) then
    return 'paused';
  end if;
  -- The studio and number limits are shared across entries, so the entry lock above does not serialise them (two
  -- requests for different entries both counted 29 and both inserted). Transaction-scoped advisory locks serialise count-and-insert,
  -- always studio first, then every held key's hash of the number in key order, so two requests can never wait on each other in a cycle.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('waitlist_sms_reconsent:studio:' || p_studio_id::text, 0));
  for v_lock in
    select distinct pg_catalog.hashtextextended('waitlist_sms_reconsent:phone:' || x.h_key_id || ':' || pg_catalog.encode(x.h_hash, 'hex'), 0)
      from public.sms_phone_hash_set(p_phone_hashes) x
     order by 1
  loop
    perform pg_catalog.pg_advisory_xact_lock(v_lock);
  end loop;

  -- Limits: 3 codes per link a day, 5 per number a day (under any key held), 30 per studio an hour.
  if (select count(*) from public.waitlist_sms_reconsent_attempts t
       where t.nonce_hash = p_nonce_hash and t.created_at > pg_catalog.clock_timestamp() - interval '1 day') >= 3
     or (select count(*) from public.waitlist_sms_reconsent_attempts t
          where t.created_at > pg_catalog.clock_timestamp() - interval '1 day'
            and exists (select 1 from public.sms_phone_hash_set(p_phone_hashes) x
                         where x.h_key_id = t.hash_key_id and x.h_hash = t.phone_hash)) >= 5
     or (select count(*) from public.waitlist_sms_reconsent_attempts t
          where t.studio_id = p_studio_id and t.created_at > pg_catalog.clock_timestamp() - interval '1 hour') >= 30 then
    return 'rate_limited';
  end if;

  select coalesce(max(s.seq), 0) into v_mark from public.sms_keyword_events s;
  insert into public.waitlist_sms_reconsent_attempts (studio_id, entry_id, nonce_hash, phone_hash, hash_key_id, ledger_watermark)
  values (p_studio_id, p_entry_id, p_nonce_hash, v_hash, p_active_key_id, v_mark);
  return 'ok';
end;
$$;

-- After the provider approved the code. recorded | used | number_changed | no_attempt | stopped_since | not_found | no_sender |
-- sender_changed (the wording shown does not contain the studio's current sending number, as its ten North American digits: the page
-- shows it as (NNN) NNN-NNNN) | invalid_input.
create or replace function public.record_waitlist_sms_reconsent(
  p_studio_id       uuid,
  p_entry_id        uuid,
  p_expected_phone  text,
  p_phone_hashes    jsonb,
  p_key_ids         text[],
  p_active_key_id   text,
  p_nonce_hash      bytea,
  p_wording_text    text,
  p_wording_version text
) returns text
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '5s'
as $$
declare
  a        jsonb;
  v_hash   bytea;
  v_phone  text;
  v_mark   bigint;
  v_sender text;
begin
  if p_studio_id is null or p_entry_id is null or p_expected_phone is null or p_nonce_hash is null
     or octet_length(p_nonce_hash) <> 32 or p_key_ids is null
     or p_wording_text is null or char_length(p_wording_text) not between 1 and 4000
     or p_wording_version is null or p_wording_version !~ '^[a-z0-9_]{1,64}$' then
    return 'invalid_input';
  end if;
  select x.h_hash into v_hash from public.sms_phone_hash_set(p_phone_hashes) x where x.h_key_id = p_active_key_id;
  if v_hash is null then
    return 'invalid_input';
  end if;

  select e.phone into v_phone from public.new_client_waitlist_entries e
   where e.id = p_entry_id and e.studio_id = p_studio_id for update;
  if not found then
    return 'not_found';
  end if;
  -- compare-and-set on the number AS STORED: a number changed since the code was sent records nothing
  if v_phone is distinct from p_expected_phone then
    return 'number_changed';
  end if;
  if exists (select 1 from public.waitlist_sms_reconsent_events r where r.nonce_hash = p_nonce_hash) then
    return 'used';
  end if;

  -- the code request this approval answers: same link, same number, within the code's lifetime
  select t.ledger_watermark into v_mark
    from public.waitlist_sms_reconsent_attempts t
   where t.entry_id = p_entry_id and t.studio_id = p_studio_id and t.nonce_hash = p_nonce_hash
     and t.created_at > pg_catalog.clock_timestamp() - interval '10 minutes'
     and exists (select 1 from public.sms_phone_hash_set(p_phone_hashes) x where x.h_key_id = t.hash_key_id and x.h_hash = t.phone_hash)
   order by t.created_at desc, t.id desc
   limit 1;
  if v_mark is null then
    return 'no_attempt';
  end if;

  a := public.waitlist_sms_reconsent_assess(p_studio_id, p_entry_id, p_phone_hashes, p_key_ids);
  -- a STOP that arrived after the code was requested wins
  if (a ->> 'max_stop_seq')::bigint > v_mark then
    return 'stopped_since';
  end if;
  -- owner decision, 7 Dec 2026: the agreement names the studio AND its sending number. The number is the studio's approved sender, read here (never
  -- taken from the caller), and the wording the person agreed to must show it; otherwise nothing is recorded.
  select case when count(*) = 1 then max(x.phone_number) end into v_sender
    from public.resolve_approved_studio_sms_sender(p_studio_id) x;
  if v_sender is null then
    return 'no_sender';
  end if;
  if pg_catalog.strpos(pg_catalog.regexp_replace(p_wording_text, '[^0-9]', '', 'g'), pg_catalog.right(v_sender, 10)) = 0 then
    return 'sender_changed';
  end if;

  insert into public.waitlist_sms_reconsent_events
    (studio_id, entry_id, nonce_hash, phone_hash, hash_key_id, sender_e164, wording_text, wording_version, choice, verification_method,
     ledger_watermark)
  values (p_studio_id, p_entry_id, p_nonce_hash, v_hash, p_active_key_id, v_sender, p_wording_text, p_wording_version, 'texts', 'sms_otp',
          v_mark);
  return 'recorded';
end;
$$;

-- Email only, chosen on the signed link. recorded | used | number_changed | not_found | no_sender | invalid_input. Needs no code: it
-- only reduces texting, and the link went to the entry's own email. Lifts and sets nothing else; never an opt-out stamp.
create or replace function public.record_waitlist_sms_email_only(
  p_studio_id       uuid,
  p_entry_id        uuid,
  p_expected_phone  text,
  p_phone_hashes    jsonb,
  p_key_ids         text[],
  p_active_key_id   text,
  p_nonce_hash      bytea,
  p_wording_text    text,
  p_wording_version text
) returns text
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '5s'
as $$
declare
  v_hash   bytea;
  v_phone  text;
  v_sender text;
begin
  if p_studio_id is null or p_entry_id is null or p_expected_phone is null or p_nonce_hash is null
     or octet_length(p_nonce_hash) <> 32 or p_key_ids is null
     or p_wording_text is null or char_length(p_wording_text) not between 1 and 4000
     or p_wording_version is null or p_wording_version !~ '^[a-z0-9_]{1,64}$' then
    return 'invalid_input';
  end if;
  select x.h_hash into v_hash from public.sms_phone_hash_set(p_phone_hashes) x where x.h_key_id = p_active_key_id;
  if v_hash is null then
    return 'invalid_input';
  end if;

  select e.phone into v_phone from public.new_client_waitlist_entries e
   where e.id = p_entry_id and e.studio_id = p_studio_id for update;
  if not found then
    return 'not_found';
  end if;
  if v_phone is distinct from p_expected_phone then
    return 'number_changed';
  end if;
  if exists (select 1 from public.waitlist_sms_reconsent_events r where r.nonce_hash = p_nonce_hash) then
    return 'used';
  end if;
  select case when count(*) = 1 then max(x.phone_number) end into v_sender
    from public.resolve_approved_studio_sms_sender(p_studio_id) x;
  if v_sender is null then
    return 'no_sender';
  end if;

  insert into public.waitlist_sms_reconsent_events
    (studio_id, entry_id, nonce_hash, phone_hash, hash_key_id, sender_e164, wording_text, wording_version, choice, verification_method,
     ledger_watermark)
  values (p_studio_id, p_entry_id, p_nonce_hash, v_hash, p_active_key_id, v_sender, p_wording_text, p_wording_version,
          'email_only', 'signed_link', (select coalesce(max(s.seq), 0) from public.sms_keyword_events s));
  return 'recorded';
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Privileges
-- ---------------------------------------------------------------------------
revoke execute on function public.waitlist_sms_reconsent_entry(uuid, uuid, uuid) from public;
revoke execute on function public.waitlist_sms_reconsent_entry(uuid, uuid, uuid) from anon;
revoke execute on function public.waitlist_sms_reconsent_entry(uuid, uuid, uuid) from authenticated;
revoke execute on function public.waitlist_sms_reconsent_entry(uuid, uuid, uuid) from service_role;
grant execute on function public.waitlist_sms_reconsent_entry(uuid, uuid, uuid) to service_role;

revoke execute on function public.waitlist_sms_reconsent_state(uuid, uuid, bytea) from public;
revoke execute on function public.waitlist_sms_reconsent_state(uuid, uuid, bytea) from anon;
revoke execute on function public.waitlist_sms_reconsent_state(uuid, uuid, bytea) from authenticated;
revoke execute on function public.waitlist_sms_reconsent_state(uuid, uuid, bytea) from service_role;
grant execute on function public.waitlist_sms_reconsent_state(uuid, uuid, bytea) to service_role;

revoke execute on function public.begin_waitlist_sms_reconsent(uuid, uuid, jsonb, text[], text, bytea) from public;
revoke execute on function public.begin_waitlist_sms_reconsent(uuid, uuid, jsonb, text[], text, bytea) from anon;
revoke execute on function public.begin_waitlist_sms_reconsent(uuid, uuid, jsonb, text[], text, bytea) from authenticated;
revoke execute on function public.begin_waitlist_sms_reconsent(uuid, uuid, jsonb, text[], text, bytea) from service_role;
grant execute on function public.begin_waitlist_sms_reconsent(uuid, uuid, jsonb, text[], text, bytea) to service_role;

revoke execute on function public.record_waitlist_sms_reconsent(uuid, uuid, text, jsonb, text[], text, bytea, text, text) from public;
revoke execute on function public.record_waitlist_sms_reconsent(uuid, uuid, text, jsonb, text[], text, bytea, text, text) from anon;
revoke execute on function public.record_waitlist_sms_reconsent(uuid, uuid, text, jsonb, text[], text, bytea, text, text) from authenticated;
revoke execute on function public.record_waitlist_sms_reconsent(uuid, uuid, text, jsonb, text[], text, bytea, text, text) from service_role;
grant execute on function public.record_waitlist_sms_reconsent(uuid, uuid, text, jsonb, text[], text, bytea, text, text) to service_role;

revoke execute on function public.record_waitlist_sms_email_only(uuid, uuid, text, jsonb, text[], text, bytea, text, text) from public;
revoke execute on function public.record_waitlist_sms_email_only(uuid, uuid, text, jsonb, text[], text, bytea, text, text) from anon;
revoke execute on function public.record_waitlist_sms_email_only(uuid, uuid, text, jsonb, text[], text, bytea, text, text) from authenticated;
revoke execute on function public.record_waitlist_sms_email_only(uuid, uuid, text, jsonb, text[], text, bytea, text, text) from service_role;
grant execute on function public.record_waitlist_sms_email_only(uuid, uuid, text, jsonb, text[], text, bytea, text, text) to service_role;

revoke execute on function public.waitlist_start_reply_entries(text, text) from public;
revoke execute on function public.waitlist_start_reply_entries(text, text) from anon;
revoke execute on function public.waitlist_start_reply_entries(text, text) from authenticated;
revoke execute on function public.waitlist_start_reply_entries(text, text) from service_role;
grant execute on function public.waitlist_start_reply_entries(text, text) to service_role;

comment on function public.waitlist_sms_reconsent_state(uuid, uuid, bytea) is
  'HON-93 (0428). {paused, nonce_used, email_only} for one studio''s waitlist and one entry; no STOP fact. Read only by the waitlist send paths, the waitlist emails and the choice page; never by the appointment verdict. service_role only.';
comment on function public.begin_waitlist_sms_reconsent(uuid, uuid, jsonb, text[], text, bytea) is
  'HON-93 (0428). Before a texts-choice code is sent: refuses a used link, a paused studio, a missing entry and the limits, never on STOP state; records the attempt with the ledger watermark read under a SHARE lock. service_role only.';
comment on function public.record_waitlist_sms_reconsent(uuid, uuid, text, jsonb, text[], text, bytea, text, text) is
  'HON-93 (0428). Writes a texts choice to waitlist_sms_reconsent_events after the provider approved the code: compare-and-set on the stored number, single use per link, refuses when a STOP arrived after the code was requested. Lifts no STOP. service_role only.';
comment on function public.record_waitlist_sms_email_only(uuid, uuid, text, jsonb, text[], text, bytea, text, text) is
  'HON-93 (0428). Writes an email-only choice to waitlist_sms_reconsent_events from the signed link: compare-and-set on the stored number, single use per link. Never an opt-out stamp. service_role only.';
comment on function public.waitlist_start_reply_entries(text, text) is
  'HON-93 (0428). For the START reply only: the open waitlist entries with the replying number (studio, number, consent and row opt-out times for the delivery rule, latest choice email only) of the studio holding exactly one active sender with this number. No STOP fact. service_role only.';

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
    'public.waitlist_sms_reconsent_entry(uuid, uuid, uuid)',
    'public.waitlist_sms_reconsent_state(uuid, uuid, bytea)',
    'public.begin_waitlist_sms_reconsent(uuid, uuid, jsonb, text[], text, bytea)',
    'public.record_waitlist_sms_reconsent(uuid, uuid, text, jsonb, text[], text, bytea, text, text)',
    'public.record_waitlist_sms_email_only(uuid, uuid, text, jsonb, text[], text, bytea, text, text)',
    'public.waitlist_start_reply_entries(text, text)'] loop
    foreach v_role in array array['anon', 'authenticated'] loop
      if has_function_privilege(v_role, v_fn, 'execute') then
        raise exception '0428 self-check: % can execute %', v_role, v_fn using errcode = 'check_violation';
      end if;
    end loop;
    if not has_function_privilege('service_role', v_fn, 'execute') then
      raise exception '0428 self-check: service_role cannot execute %', v_fn using errcode = 'check_violation';
    end if;
  end loop;
  foreach v_fn in array array[
    'public.waitlist_sms_reconsent_assess(uuid, uuid, jsonb, text[])',
    'public.waitlist_sms_reconsent_guard()'] loop
    foreach v_role in array array['anon', 'authenticated', 'service_role'] loop
      if has_function_privilege(v_role, v_fn, 'execute') then
        raise exception '0428 self-check: % can execute %', v_role, v_fn using errcode = 'check_violation';
      end if;
    end loop;
  end loop;
  foreach v_tbl in array array['public.waitlist_sms_reconsent_attempts', 'public.waitlist_sms_reconsent_events'] loop
    foreach v_role in array array['anon', 'authenticated', 'service_role'] loop
      if has_table_privilege(v_role, v_tbl, 'select, insert, update, delete, truncate, references, trigger') then
        raise exception '0428 self-check: % holds a privilege on %', v_role, v_tbl using errcode = 'check_violation';
      end if;
    end loop;
  end loop;
end $$;

commit;
