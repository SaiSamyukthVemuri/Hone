-- ===========================================================================
-- 0428: HON-93 waitlist text re-consent after a STOP (client-driven, phone-verified, one studio).
-- ===========================================================================
--
-- WHY. A STOP stops waitlist texts phone-wide and for good (lib/sms/phone-suppression-lookup.ts): START alone never restores them
-- (Sam, 5 Dec 2026). The only way back is the person's own agreement, given on a signed link from a waitlist email, for ONE studio's
-- waitlist, proved by a one-time code to the number on that entry (Privacy addendum D.3). This migration holds the evidence and decides
-- the lift in SQL; the page, the token and the code are in the application.
--
-- WRITTEN RE-CONSENT NAMES THE STUDIO AND THE SENDING NUMBER (Sam, 7 Dec 2026). Each agreement records the studio's approved sending
-- number at the moment it was given (sender_e164, read from 0427 resolve_approved_studio_sms_sender, never from the caller), and the stored
-- wording must contain that number. The lift holds only while the studio still sends from that number: a new number needs a new agreement.
--
-- WHAT IS STORED. Keyed hashes only (sms_keyword_events pattern, 0423): no phone number, no last four, no code, no provider payload.
-- waitlist_sms_reconsent_attempts records each code request (for the limits and the STOP watermark). waitlist_sms_reconsent_events
-- records each verified agreement with the exact wording and version. Both are append-only and are deleted with their entry (erasure)
-- or studio. The STOP ledger itself is never written or changed here; a re-consent never rewrites a STOP.
--
-- THE LIFT (Privacy D.3.5), decided by waitlist_sms_reconsent_assess, all in SQL:
--   - only for (studio, entry, number hash): another studio's waitlist, and every appointment text, are untouched. Nothing here is read
--     by sms_send_permission_facts, and nothing sets sms_consent_events.phone_verified_at;
--   - only ledger STOPs to a STUDIO's own number (0427 classification, platform numbers included) can be lifted. Never an unknown-sender
--     STOP (Hone's shared number, a deleted studio's number, a legacy STOP), never a practitioner's withdrawal on any row with the number,
--     never a row stamp no studio-sender ledger STOP explains;
--   - "later than every STOP" is by LEDGER SEQUENCE: the code request reads the ledger's highest seq under a SHARE lock (so no
--     uncommitted STOP can later commit below it); a STOP above that watermark, before approval or after it, blocks again;
--   - the keyring fails closed: a ledger row under a key the caller does not hold means no lift; a re-consent row under such a key is
--     ignored (it is not lost, and counts again once its key is back in the ring);
--   - a changed number on the entry matches no stored hash, so the lift and the link both die.
--
-- PRIVILEGES. Both tables: RLS forced, every privilege revoked from public, anon, authenticated and service_role. The internal assessor
-- and the guard: no EXECUTE for anyone. The four service_role functions are revoked from all four roles by name and granted back to
-- service_role only.
-- ===========================================================================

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
  verification_method text        not null default 'sms_otp' check (verification_method = 'sms_otp'),
  ledger_watermark    bigint      not null check (ledger_watermark >= 0),
  verified_at         timestamptz not null default pg_catalog.clock_timestamp()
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
  'HON-93 (0428). A client''s verified agreement to waitlist texts from ONE studio and ONE of its sending numbers after a STOP: the studio, the sending number (sender_e164), the exact wording (which shows that number) and version, the person''s number''s keyed hash, sms_otp, the ledger watermark and the time. Lifts only ledger STOPs to studio numbers for that studio''s waitlist texts; never read by the appointment verdict. Append-only; deleted with its entry or studio. Written only by record_waitlist_sms_reconsent.';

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
  v_phone   text;
  v_consent timestamptz;
  v_sender  text;
begin
  -- the number the studio's texts would leave from now; none (or an ambiguous pair) means no agreement can be in effect
  select case when count(*) = 1 then max(a.phone_number) end into v_sender
    from public.resolve_approved_studio_sms_sender(p_studio_id) a;
  select public.sms_normalized_phone(coalesce(e.phone, '')), e.sms_consent_at
    into v_phone, v_consent
    from public.new_client_waitlist_entries e
   where e.id = p_entry_id and e.studio_id = p_studio_id;
  if not found or v_phone is null or p_phone_hashes is null or p_key_ids is null then
    return jsonb_build_object('entry_found', found and v_phone is not null, 'liftable', false, 'lifted', false);
  end if;
  return (
  with h as (select x.h_key_id, x.h_hash from public.sms_phone_hash_set(p_phone_hashes) x),
       ev as (select s.seq, s.kind, s.occurred_at,
                     s.sender_e164 is not null
                     and exists (select 1 from public.studio_sms_senders ss
                                  where ss.phone_number = s.sender_e164 or ss.claimed_phone_number = s.sender_e164)
                     and not exists (select 1 from public.sms_platform_numbers x where x.phone_e164 = s.sender_e164) as studio_sender
                from public.sms_keyword_events s
               where s.phone_e164 = v_phone
                  or exists (select 1 from h where h.h_key_id = s.hash_key_id and h.h_hash = s.phone_hash)),
       st as (select c.id, c.sms_opted_out_at as at, c.sms_opt_out_source as src
                from public.clients c
               where c.sms_opted_out_at is not null and public.sms_normalized_phone(c.phone) = v_phone
              union all
              select e.id, e.sms_opted_out_at, e.sms_opt_out_source
                from public.new_client_waitlist_entries e
               where e.sms_opted_out_at is not null and public.sms_normalized_phone(e.phone) = v_phone),
       rc as (select r.ledger_watermark, r.verified_at
                from public.waitlist_sms_reconsent_events r
               where r.studio_id = p_studio_id and r.entry_id = p_entry_id
                 -- an agreement names the sending number: it is in effect only while the studio sends from that number
                 and r.sender_e164 = v_sender
                 and exists (select 1 from h where h.h_key_id = r.hash_key_id and h.h_hash = r.phone_hash)
               order by r.verified_at desc, r.id desc
               limit 1),
       f as (select
               exists (select 1 from public.sms_keyword_events g
                        where g.hash_key_id is not null and g.hash_key_id <> all (p_key_ids))                       as keyring_gap,
               exists (select 1 from ev where ev.kind = 'stop' and not ev.studio_sender)                           as unknown_stop,
               exists (select 1 from st where st.src is distinct from 'twilio_stop')                               as practitioner_stamp,
               exists (select 1 from st where st.src = 'twilio_stop' and not exists (
                         select 1 from ev where ev.kind = 'stop' and ev.studio_sender
                            and pg_catalog.date_trunc('milliseconds', ev.occurred_at)
                              = pg_catalog.date_trunc('milliseconds', st.at)))                                     as unexplained_stamp,
               (select max(ev.seq) from ev where ev.kind = 'stop')                                                 as max_stop_seq,
               (select max(st.at) from st)                                                                         as max_stamp_at,
               exists (select 1 from st)                                                                           as stamped,
               (select coalesce(jsonb_agg(st.id), '[]'::jsonb) from st where st.src = 'twilio_stop')               as twilio_rows,
               (select rc.ledger_watermark from rc)                                                                as rc_watermark,
               (select rc.verified_at from rc)                                                                     as rc_verified_at),
       l as (select f.*,
                    v_consent is not null and not f.keyring_gap and not f.unknown_stop and not f.practitioner_stamp
                    and not f.unexplained_stamp and (f.max_stop_seq is not null or f.stamped) as liftable
               from f)
  select jsonb_build_object(
    'entry_found', true,
    'liftable', l.liftable,
    -- a verified re-consent later, by ledger sequence, than every STOP for this number, and later than every row stamp
    'lifted', l.liftable and l.rc_watermark is not null
              and l.rc_watermark >= coalesce(l.max_stop_seq, 0)
              and (l.max_stamp_at is null or l.max_stamp_at < l.rc_verified_at),
    'max_stop_seq', coalesce(l.max_stop_seq, 0),
    'cleared_row_ids', l.twilio_rows)
  from l
  );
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
) returns table (entry_id uuid, phone text)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select e.id, e.phone
    from public.new_client_waitlist_entries e
   where e.studio_id = p_studio_id
     and ((p_entry_id is not null and p_invitation_id is null and e.id = p_entry_id)
          or (p_entry_id is null and p_invitation_id is not null and e.id = (
                select i.entry_id from public.new_client_waitlist_invitations i
                 where i.id = p_invitation_id and i.studio_id = p_studio_id)));
$$;

-- What the send path, the email and the page need. cleared_row_ids is non-empty only when lifted: the opted-out client and entry rows
-- for this number whose Twilio-STOP stamps this re-consent outranks. Nothing else may be discounted.
create or replace function public.waitlist_sms_reconsent_state(
  p_studio_id    uuid,
  p_entry_id     uuid,
  p_phone_hashes jsonb,
  p_key_ids      text[],
  p_nonce_hash   bytea default null
) returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  a jsonb := public.waitlist_sms_reconsent_assess(p_studio_id, p_entry_id, p_phone_hashes, p_key_ids);
  v_lifted boolean := coalesce((a ->> 'lifted')::boolean, false);
begin
  return jsonb_build_object(
    'liftable', coalesce((a ->> 'liftable')::boolean, false),
    'lifted', v_lifted,
    'cleared_row_ids', case when v_lifted then a -> 'cleared_row_ids' else '[]'::jsonb end,
    'paused', public.studio_sms_paused(p_studio_id),
    'nonce_used', p_nonce_hash is not null and exists (
       select 1 from public.waitlist_sms_reconsent_events r where r.nonce_hash = p_nonce_hash));
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Writers (service_role)
-- ---------------------------------------------------------------------------

-- Before a code is sent. ok | used | paused | not_liftable | already_on | rate_limited | invalid_input.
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
  a       jsonb;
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
    return 'not_liftable';
  end if;

  if exists (select 1 from public.waitlist_sms_reconsent_events r where r.nonce_hash = p_nonce_hash) then
    return 'used';
  end if;
  if public.studio_sms_paused(p_studio_id) then
    return 'paused';
  end if;
  a := public.waitlist_sms_reconsent_assess(p_studio_id, p_entry_id, p_phone_hashes, p_key_ids);
  if not coalesce((a ->> 'liftable')::boolean, false) then
    return 'not_liftable';
  end if;
  if coalesce((a ->> 'lifted')::boolean, false) then
    return 'already_on';
  end if;

  -- The studio and number limits are shared across entries, so the entry lock above does not serialise them (Codex P2 4818889047: two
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

-- After the provider approved the code. recorded | used | number_changed | no_attempt | stopped_since | not_liftable | no_sender |
-- sender_changed (the wording shown does not contain the studio's current sending number) | invalid_input.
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
    return 'not_liftable';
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
  if not coalesce((a ->> 'liftable')::boolean, false) then
    return 'not_liftable';
  end if;
  -- a STOP that arrived after the code was requested wins
  if (a ->> 'max_stop_seq')::bigint > v_mark then
    return 'stopped_since';
  end if;
  -- Sam, 7 Dec 2026: the agreement names the studio AND its sending number. The number is the studio's approved sender, read here (never
  -- taken from the caller), and the wording the person agreed to must show it; otherwise nothing is recorded.
  select case when count(*) = 1 then max(x.phone_number) end into v_sender
    from public.resolve_approved_studio_sms_sender(p_studio_id) x;
  if v_sender is null then
    return 'no_sender';
  end if;
  if pg_catalog.strpos(pg_catalog.regexp_replace(p_wording_text, '[^0-9]', '', 'g'), pg_catalog.substr(v_sender, 2)) = 0 then
    return 'sender_changed';
  end if;

  insert into public.waitlist_sms_reconsent_events
    (studio_id, entry_id, nonce_hash, phone_hash, hash_key_id, sender_e164, wording_text, wording_version, ledger_watermark)
  values (p_studio_id, p_entry_id, p_nonce_hash, v_hash, p_active_key_id, v_sender, p_wording_text, p_wording_version, v_mark);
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

revoke execute on function public.waitlist_sms_reconsent_state(uuid, uuid, jsonb, text[], bytea) from public;
revoke execute on function public.waitlist_sms_reconsent_state(uuid, uuid, jsonb, text[], bytea) from anon;
revoke execute on function public.waitlist_sms_reconsent_state(uuid, uuid, jsonb, text[], bytea) from authenticated;
revoke execute on function public.waitlist_sms_reconsent_state(uuid, uuid, jsonb, text[], bytea) from service_role;
grant execute on function public.waitlist_sms_reconsent_state(uuid, uuid, jsonb, text[], bytea) to service_role;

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

comment on function public.waitlist_sms_reconsent_state(uuid, uuid, jsonb, text[], bytea) is
  'HON-93 (0428). {liftable, lifted, cleared_row_ids, paused, nonce_used} for one studio''s waitlist texts to one entry''s number. Read only by the waitlist send paths, the waitlist emails and the re-consent page; never by the appointment verdict. service_role only.';
comment on function public.begin_waitlist_sms_reconsent(uuid, uuid, jsonb, text[], text, bytea) is
  'HON-93 (0428). Before a re-consent code is sent: refuses a used link, a paused studio, a STOP that cannot be lifted, an already-lifted entry and the limits; records the attempt with the ledger watermark read under a SHARE lock. service_role only.';
comment on function public.record_waitlist_sms_reconsent(uuid, uuid, text, jsonb, text[], text, bytea, text, text) is
  'HON-93 (0428). The one writer of waitlist_sms_reconsent_events, after the provider approved the code: compare-and-set on the stored number, single use per link, refuses when a STOP arrived after the code was requested. service_role only.';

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
    'public.waitlist_sms_reconsent_state(uuid, uuid, jsonb, text[], bytea)',
    'public.begin_waitlist_sms_reconsent(uuid, uuid, jsonb, text[], text, bytea)',
    'public.record_waitlist_sms_reconsent(uuid, uuid, text, jsonb, text[], text, bytea, text, text)'] loop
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
