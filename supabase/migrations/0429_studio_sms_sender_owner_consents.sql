-- 0429 HON-93: the studio OWNER's consent to setting up the studio's sending number (owner decision, 6 Dec 2026, option B: a durable record).
--
-- WHAT. One append-only row each time a studio owner confirms number setup in the picker: the studio, the owner (auth user id), the
-- time, the exact text of each statement shown and its version, the two choices as named fields, and whether it was a new number or a
-- connected one. The picker claims nothing unless this row was written in the same server action, before any provider call.
--
-- WHAT IT IS NOT. Not a client's SMS consent: no shared table, type or command with 0409's sms_consent_events or 0410's STOP/START
-- ledger (privacy review 2.1.4). The studio's number is not stored here, and the owner's test number is never stored (only its HMAC,
-- purged an hour after its start by the next setup or by a daily purge, so within about a day; privacy review 2.1.5). The HELP
-- contact the owner confirms may be a phone number: it is stored because anyone who texts HELP is shown it. It does not authorize
-- registering the studio's business details with the carriers; that is a separate consent, not built here (privacy review 2.3 / 3.3).
--
-- ONE WRITER. record_studio_sms_sender_owner_consent, security definer, EXECUTE for service_role only. It re-derives that the user is an
-- ACTIVE OWNER of the studio, as 0191's claim does, so a member who is not the owner cannot be recorded as consenting.
--
-- ACCESS. RLS forced, no policy, every table privilege revoked from every API role including service_role: nothing reads or writes the
-- table except the writer. Deleted only with its studio (the 0409 guard pattern).
--
-- THE TEXTING NAME AND HELP CONTACT (owner decision, 6 Dec, option A). In the same step the owner EXPLICITLY confirms the short name the studio's
-- texts carry and the contact a client reaches by replying HELP (an email address or a phone number). Both are kept on the consent row
-- (the history: who confirmed what, when) and, in the same transaction, as the studio's CURRENT values in studio_sms_identities with the
-- confirming user and time. They are deliberately NOT columns on public.studios: owners may update studios rows directly (0001's
-- "studios: owners update" policy and table-level grants), which would let a value appear without this confirmation. Nothing here defaults
-- them from any other studio field. Until a row exists, HELP answers with Hone support.
--
-- THE HELP LOOKUP. Section 3c redefines 0426's sms_help_studio_for_number (same signature and columns) to return the confirmed texting
-- name, and the HELP contact only once the owner confirmed it. The rollback restores 0426's body.
--
-- THE CAMPAIGN SWEEP. Section 3d adds studio_sms_campaign_sweep_batch, the narrow read the daily campaign-binding sweep needs (0191
-- revoked studio_sms_senders from service_role, so the sweep's direct read always failed).
--
-- DEPENDS ON: public.studios, public.practitioners (0001 and later); 0426's sms_help_studio_for_number, 0191's studio_sms_senders and
-- 0229's studio_sms_sender_campaign_bindings
-- (apply after 0427). 0425 is permanently skipped: this file held that number before it was renumbered.
-- ORDER: deploy-first-compatible (the old and the new application both work whether or not this migration is in production; the receipt names the tests that prove it)

begin;
set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1. The table
-- ---------------------------------------------------------------------------
create table public.studio_sms_sender_owner_consents (
  id                       uuid        primary key default gen_random_uuid(),
  studio_id                uuid        not null references public.studios (id) on delete cascade,
  -- The auth user who confirmed. No FK, so the evidence outlives a removed login.
  owner_user_id            uuid        not null,
  consented_at             timestamptz not null default pg_catalog.clock_timestamp(),
  consent_version          text        not null check (consent_version ~ '^sms_sender_owner_consent_v[0-9]{1,4}$'),
  -- The exact wording of each statement as shown.
  text_test_text           text        not null check (char_length(text_test_text) between 1 and 2000),
  text_clients_opt_in      text        not null check (char_length(text_clients_opt_in) between 1 and 2000),
  -- The choices, named. A row is written only when both were accepted; they are stored so a later statement is never read as accepted.
  accepted_test_text       boolean     not null check (accepted_test_text),
  accepted_clients_opt_in  boolean     not null check (accepted_clients_opt_in),
  action                   text        not null check (action in ('select', 'connect')),
  -- Confirmed by the owner in the same step: the short name texts carry, and the HELP contact (email or E.164).
  sms_display_name         text        not null check (char_length(sms_display_name) between 1 and 30 and sms_display_name = btrim(sms_display_name) and sms_display_name !~ '[[:cntrl:]]'),
  help_contact             text        not null check (
    char_length(help_contact) <= 254
    and (help_contact ~ '^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$' or help_contact ~ '^\+[1-9][0-9]{7,14}$'))
);

create index studio_sms_sender_owner_consents_studio_idx
  on public.studio_sms_sender_owner_consents (studio_id, consented_at desc);

alter table public.studio_sms_sender_owner_consents enable row level security;
alter table public.studio_sms_sender_owner_consents force row level security;

revoke all on table public.studio_sms_sender_owner_consents from public;
revoke all on table public.studio_sms_sender_owner_consents from anon;
revoke all on table public.studio_sms_sender_owner_consents from authenticated;
revoke all on table public.studio_sms_sender_owner_consents from service_role;

comment on table public.studio_sms_sender_owner_consents is
  'HON-93 (0429): append-only record of a studio owner confirming sending-number setup: studio, owner user id, time, exact wording and version of each statement, the two choices, and select/connect. No phone number. Written only by record_studio_sms_sender_owner_consent (service_role). Not client SMS consent. Deleted only with its studio.';

-- ---------------------------------------------------------------------------
-- 1b. The studio's CURRENT confirmed texting name and HELP contact
-- ---------------------------------------------------------------------------
create table public.studio_sms_identities (
  studio_id                      uuid        primary key references public.studios (id) on delete cascade,
  sms_display_name               text        not null check (char_length(sms_display_name) between 1 and 30 and sms_display_name = btrim(sms_display_name) and sms_display_name !~ '[[:cntrl:]]'),
  sms_help_contact               text        not null check (
    char_length(sms_help_contact) <= 254
    and (sms_help_contact ~ '^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$' or sms_help_contact ~ '^\+[1-9][0-9]{7,14}$')),
  sms_help_contact_confirmed_at  timestamptz not null,
  -- The auth user (an active owner at the time) who confirmed. No FK, as on the consent row.
  sms_help_contact_confirmed_by  uuid        not null,
  -- The consent row this confirmation was made in.
  consent_id                     uuid        not null references public.studio_sms_sender_owner_consents (id)
);

alter table public.studio_sms_identities enable row level security;
alter table public.studio_sms_identities force row level security;

revoke all on table public.studio_sms_identities from public;
revoke all on table public.studio_sms_identities from anon;
revoke all on table public.studio_sms_identities from authenticated;
revoke all on table public.studio_sms_identities from service_role;
-- The HELP reply and the sms-copy lane read it server-side. No API role may write it; only the consent writer does.
grant select on table public.studio_sms_identities to service_role;

comment on table public.studio_sms_identities is
  'HON-93 (0429): a studio''s current owner-confirmed texting name and HELP contact, with who confirmed and when. Written only by record_studio_sms_sender_owner_consent in the same transaction as its consent row. service_role may read; no role may write. No row: HELP answers with Hone support.';

-- ---------------------------------------------------------------------------
-- 2. Append-only: the one allowed delete is the cascade from the studio row (its parent is already gone)
-- ---------------------------------------------------------------------------
create or replace function public.studio_sms_sender_owner_consents_guard()
returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_op = 'DELETE'
     and not exists (select 1 from public.studios s where s.id = old.studio_id) then
    return old;
  end if;
  raise exception 'studio_sms_sender_owner_consents is append-only' using errcode = 'check_violation';
end;
$$;

create trigger studio_sms_sender_owner_consents_row_guard
  before update or delete on public.studio_sms_sender_owner_consents
  for each row execute function public.studio_sms_sender_owner_consents_guard();
create trigger studio_sms_sender_owner_consents_truncate_guard
  before truncate on public.studio_sms_sender_owner_consents
  for each statement execute function public.studio_sms_sender_owner_consents_guard();

revoke all privileges on function public.studio_sms_sender_owner_consents_guard() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. The one writer
-- ---------------------------------------------------------------------------
create or replace function public.record_studio_sms_sender_owner_consent(
  p_studio_id                uuid,
  p_owner_user_id            uuid,
  p_consent_version          text,
  p_text_test_text           text,
  p_text_clients_opt_in      text,
  p_accepted_test_text       boolean,
  p_accepted_clients_opt_in  boolean,
  p_action                   text,
  p_sms_display_name         text,
  p_help_contact             text
) returns table (result text, consent_id uuid)
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '5s'
as $$
declare
  v_id uuid;
  v_at timestamptz;
begin
  if p_studio_id is null or p_owner_user_id is null
     or p_consent_version is null or p_consent_version !~ '^sms_sender_owner_consent_v[0-9]{1,4}$'
     or p_text_test_text is null or char_length(p_text_test_text) not between 1 and 2000
     or p_text_clients_opt_in is null or char_length(p_text_clients_opt_in) not between 1 and 2000
     or p_action is null or p_action not in ('select', 'connect')
     or p_sms_display_name is null or char_length(p_sms_display_name) not between 1 and 30
     or p_sms_display_name <> btrim(p_sms_display_name) or p_sms_display_name ~ '[[:cntrl:]]'
     or p_help_contact is null or char_length(p_help_contact) > 254
     or not (p_help_contact ~ '^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$' or p_help_contact ~ '^\+[1-9][0-9]{7,14}$') then
    return query select 'invalid_input'::text, null::uuid;
    return;
  end if;
  -- Both statements must be accepted; anything else is not a consent and is not recorded.
  if p_accepted_test_text is distinct from true or p_accepted_clients_opt_in is distinct from true then
    return query select 'not_accepted'::text, null::uuid;
    return;
  end if;
  -- The consenting user must be an ACTIVE OWNER of this studio (as 0191's claim re-derives it).
  if not exists (
    select 1
      from public.practitioners p
     where p.studio_id = p_studio_id
       and p.user_id   = p_owner_user_id
       and p.active    = true
       and p.role      = 'owner'
  ) then
    return query select 'not_owner'::text, null::uuid;
    return;
  end if;

  insert into public.studio_sms_sender_owner_consents
    (studio_id, owner_user_id, consent_version, text_test_text, text_clients_opt_in,
     accepted_test_text, accepted_clients_opt_in, action, sms_display_name, help_contact)
  values
    (p_studio_id, p_owner_user_id, p_consent_version, p_text_test_text, p_text_clients_opt_in,
     p_accepted_test_text, p_accepted_clients_opt_in, p_action, p_sms_display_name, p_help_contact)
  returning id, consented_at into v_id, v_at;

  -- The studio's current confirmed name and HELP contact: exactly what this owner just confirmed, at this consent's time.
  insert into public.studio_sms_identities
    (studio_id, sms_display_name, sms_help_contact, sms_help_contact_confirmed_at, sms_help_contact_confirmed_by, consent_id)
  values
    (p_studio_id, p_sms_display_name, p_help_contact, v_at, p_owner_user_id, v_id)
  on conflict (studio_id) do update
    set sms_display_name              = excluded.sms_display_name,
        sms_help_contact              = excluded.sms_help_contact,
        sms_help_contact_confirmed_at = excluded.sms_help_contact_confirmed_at,
        sms_help_contact_confirmed_by = excluded.sms_help_contact_confirmed_by,
        consent_id                    = excluded.consent_id;

  return query select 'recorded'::text, v_id;
end;
$$;

revoke execute on function public.record_studio_sms_sender_owner_consent(uuid, uuid, text, text, text, boolean, boolean, text, text, text) from public;
revoke execute on function public.record_studio_sms_sender_owner_consent(uuid, uuid, text, text, text, boolean, boolean, text, text, text) from anon;
revoke execute on function public.record_studio_sms_sender_owner_consent(uuid, uuid, text, text, text, boolean, boolean, text, text, text) from authenticated;
revoke execute on function public.record_studio_sms_sender_owner_consent(uuid, uuid, text, text, text, boolean, boolean, text, text, text) from service_role;
grant execute on function public.record_studio_sms_sender_owner_consent(uuid, uuid, text, text, text, boolean, boolean, text, text, text) to service_role;

comment on function public.record_studio_sms_sender_owner_consent(uuid, uuid, text, text, text, boolean, boolean, text, text, text) is
  'HON-93 (0429): the only writer of studio_sms_sender_owner_consents. service_role only. Refuses unless both statements were accepted and the user is an active owner of the studio. Also sets the studio''s current confirmed texting name and HELP contact (studio_sms_identities). Never stores the owner''s test number.';

-- ---------------------------------------------------------------------------
-- 3b. The owner's test number: proved through Twilio Verify before any test text (owner decision, 6 Dec)
-- ---------------------------------------------------------------------------
-- Twilio Verify sends and checks the code; it owns the code, its expiry and its retries. Hone stores NO code and no attempt count: only
-- the RESULT, short-lived. One row per start: the number as an HMAC under SMS_PHONE_HASH_KEYS (computed by the app in its own domain,
-- never the keyword ledger's), the key id, the studio, the owner, a ten-minute window, and the proved/used stamps. Rows are purged an hour
-- after they start (the window the per-studio and per-number limits count): by start itself, and on a clock by
-- purge_expired_studio_sms_test_verifications, which the daily cron /api/cron/sms-test-verification-purge calls.
create table public.studio_sms_sender_test_verifications (
  id             uuid primary key default gen_random_uuid(),
  studio_id      uuid not null references public.studios (id) on delete cascade,
  owner_user_id  uuid not null,
  phone_hash     text not null check (phone_hash ~ '^[0-9a-f]{64}$'),
  hash_key_id    text not null check (hash_key_id ~ '^[a-z0-9_-]{1,32}$'),
  created_at     timestamptz not null default pg_catalog.clock_timestamp(),
  expires_at     timestamptz not null,
  verified_at    timestamptz,
  consumed_at    timestamptz,
  constraint studio_sms_sender_test_verifications_life check (expires_at > created_at and expires_at <= created_at + interval '10 minutes'),
  constraint studio_sms_sender_test_verifications_order check (consumed_at is null or verified_at is not null)
);

create index if not exists studio_sms_sender_test_verifications_studio_idx
  on public.studio_sms_sender_test_verifications (studio_id, created_at);
create index if not exists studio_sms_sender_test_verifications_phone_idx
  on public.studio_sms_sender_test_verifications (phone_hash, created_at);

alter table public.studio_sms_sender_test_verifications enable row level security;
alter table public.studio_sms_sender_test_verifications force row level security;

revoke all on table public.studio_sms_sender_test_verifications from public;
revoke all on table public.studio_sms_sender_test_verifications from anon;
revoke all on table public.studio_sms_sender_test_verifications from authenticated;
revoke all on table public.studio_sms_sender_test_verifications from service_role;

comment on table public.studio_sms_sender_test_verifications is
  'HON-93 (0429): short-lived results of Twilio Verify checks of the number an owner types for the sender picker''s test text. The number only as an HMAC; no code. Purged an hour after its start by the next setup or by the daily purge_expired_studio_sms_test_verifications, so within about a day. Written only by start/approve/consume_studio_sms_test_verification and read by pending_studio_sms_test_verification (service_role).';

create or replace function public.start_studio_sms_test_verification(
  p_studio_id      uuid,
  p_owner_user_id  uuid,
  p_phone_hash     text,
  p_hash_key_id    text
) returns table (result text, verification_id uuid)
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '5s'
as $$
declare
  v_id uuid;
  v_now timestamptz;
begin
  if p_studio_id is null or p_owner_user_id is null
     or p_phone_hash is null or p_phone_hash !~ '^[0-9a-f]{64}$'
     or p_hash_key_id is null or p_hash_key_id !~ '^[a-z0-9_-]{1,32}$' then
    return query select 'invalid_input'::text, null::uuid;
    return;
  end if;
  if not exists (
    select 1 from public.practitioners p
     where p.studio_id = p_studio_id and p.user_id = p_owner_user_id and p.active = true and p.role = 'owner'
  ) then
    return query select 'not_owner'::text, null::uuid;
    return;
  end if;
  -- Serialise the counts: studio first, then number, always in that order.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('hone:sms-test-verification:studio:' || p_studio_id::text, 0));
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('hone:sms-test-verification:phone:' || p_phone_hash, 0));
  delete from public.studio_sms_sender_test_verifications v
   where v.created_at <= pg_catalog.clock_timestamp() - interval '1 hour';
  if (select count(*) from public.studio_sms_sender_test_verifications v where v.studio_id = p_studio_id) >= 5 then
    return query select 'rate_limited_studio'::text, null::uuid;
    return;
  end if;
  if (select count(*) from public.studio_sms_sender_test_verifications v where v.phone_hash = p_phone_hash) >= 3 then
    return query select 'rate_limited_number'::text, null::uuid;
    return;
  end if;
  -- One clock reading for both stamps: two calls can fall in different microseconds and break the ten-minute check.
  v_now := pg_catalog.clock_timestamp();
  insert into public.studio_sms_sender_test_verifications (studio_id, owner_user_id, phone_hash, hash_key_id, created_at, expires_at)
  values (p_studio_id, p_owner_user_id, p_phone_hash, p_hash_key_id,
          v_now, v_now + interval '10 minutes')
  returning id into v_id;
  return query select 'started'::text, v_id;
end;
$$;

-- Is this verification open for this number (so the app may ask Verify about it)? Read only.
create or replace function public.pending_studio_sms_test_verification(
  p_verification_id uuid,
  p_studio_id       uuid,
  p_owner_user_id   uuid,
  p_phone_hash      text
) returns table (result text)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select coalesce((
    select case when pg_catalog.clock_timestamp() >= t.expires_at then 'expired' else 'pending' end
      from public.studio_sms_sender_test_verifications t
     where t.id = p_verification_id and t.studio_id = p_studio_id and t.owner_user_id = p_owner_user_id
       and t.phone_hash = p_phone_hash and t.consumed_at is null
  ), 'not_found')::text;
$$;

-- Record Twilio Verify's approval: only for the same studio, owner and number, inside the window, not yet used.
create or replace function public.approve_studio_sms_test_verification(
  p_verification_id uuid,
  p_studio_id       uuid,
  p_owner_user_id   uuid,
  p_phone_hash      text
) returns table (result text)
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '5s'
as $$
declare
  v public.studio_sms_sender_test_verifications%rowtype;
begin
  select * into v from public.studio_sms_sender_test_verifications t
   where t.id = p_verification_id and t.studio_id = p_studio_id and t.owner_user_id = p_owner_user_id
     and t.phone_hash = p_phone_hash and t.consumed_at is null
   for update;
  if not found then
    return query select 'not_found'::text;
    return;
  end if;
  if pg_catalog.clock_timestamp() >= v.expires_at then
    return query select 'expired'::text;
    return;
  end if;
  update public.studio_sms_sender_test_verifications t set verified_at = pg_catalog.clock_timestamp() where t.id = v.id;
  return query select 'verified'::text;
end;
$$;

create or replace function public.consume_studio_sms_test_verification(
  p_verification_id uuid,
  p_studio_id       uuid,
  p_owner_user_id   uuid,
  p_phone_hash      text
) returns table (result text)
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '5s'
as $$
begin
  -- Once only, for the same number, while unexpired, and only for a still-active owner.
  update public.studio_sms_sender_test_verifications t
     set consumed_at = pg_catalog.clock_timestamp()
   where t.id = p_verification_id and t.studio_id = p_studio_id and t.owner_user_id = p_owner_user_id
     and t.phone_hash = p_phone_hash and t.verified_at is not null and t.consumed_at is null
     and pg_catalog.clock_timestamp() < t.expires_at
     and exists (
       select 1 from public.practitioners p
        where p.studio_id = p_studio_id and p.user_id = p_owner_user_id and p.active = true and p.role = 'owner'
     );
  return query select case when found then 'consumed' else 'not_verified' end::text;
end;
$$;

-- The clock purge: rows an hour past their start, whatever happened to them. Returns a count only.
create or replace function public.purge_expired_studio_sms_test_verifications()
returns integer
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_purged integer;
begin
  delete from public.studio_sms_sender_test_verifications v
   where v.created_at <= pg_catalog.clock_timestamp() - interval '1 hour';
  get diagnostics v_purged = row_count;
  return v_purged;
end;
$$;

revoke execute on function public.start_studio_sms_test_verification(uuid, uuid, text, text) from public;
revoke execute on function public.start_studio_sms_test_verification(uuid, uuid, text, text) from anon;
revoke execute on function public.start_studio_sms_test_verification(uuid, uuid, text, text) from authenticated;
revoke execute on function public.start_studio_sms_test_verification(uuid, uuid, text, text) from service_role;
grant execute on function public.start_studio_sms_test_verification(uuid, uuid, text, text) to service_role;
revoke execute on function public.pending_studio_sms_test_verification(uuid, uuid, uuid, text) from public;
revoke execute on function public.pending_studio_sms_test_verification(uuid, uuid, uuid, text) from anon;
revoke execute on function public.pending_studio_sms_test_verification(uuid, uuid, uuid, text) from authenticated;
revoke execute on function public.pending_studio_sms_test_verification(uuid, uuid, uuid, text) from service_role;
grant execute on function public.pending_studio_sms_test_verification(uuid, uuid, uuid, text) to service_role;
revoke execute on function public.approve_studio_sms_test_verification(uuid, uuid, uuid, text) from public;
revoke execute on function public.approve_studio_sms_test_verification(uuid, uuid, uuid, text) from anon;
revoke execute on function public.approve_studio_sms_test_verification(uuid, uuid, uuid, text) from authenticated;
revoke execute on function public.approve_studio_sms_test_verification(uuid, uuid, uuid, text) from service_role;
grant execute on function public.approve_studio_sms_test_verification(uuid, uuid, uuid, text) to service_role;
revoke execute on function public.consume_studio_sms_test_verification(uuid, uuid, uuid, text) from public;
revoke execute on function public.consume_studio_sms_test_verification(uuid, uuid, uuid, text) from anon;
revoke execute on function public.consume_studio_sms_test_verification(uuid, uuid, uuid, text) from authenticated;
revoke execute on function public.consume_studio_sms_test_verification(uuid, uuid, uuid, text) from service_role;
grant execute on function public.consume_studio_sms_test_verification(uuid, uuid, uuid, text) to service_role;
revoke execute on function public.purge_expired_studio_sms_test_verifications() from public;
revoke execute on function public.purge_expired_studio_sms_test_verifications() from anon;
revoke execute on function public.purge_expired_studio_sms_test_verifications() from authenticated;
revoke execute on function public.purge_expired_studio_sms_test_verifications() from service_role;
grant execute on function public.purge_expired_studio_sms_test_verifications() to service_role;

-- ---------------------------------------------------------------------------
-- 3c. The HELP lookup (0426 section 4) reads the confirmed identity
-- ---------------------------------------------------------------------------
-- 0426 created sms_help_studio_for_number with display_name and help_contact always null. Same signature, same columns, same "exactly
-- one ACTIVE sender for the number" rule, still not routed through 0427's paused resolver (HELP answers while a studio is paused). The
-- display name is the owner-confirmed texting name, and the contact is returned ONLY when the owner confirmed it; with no identity row
-- both are null and HELP points to Hone support. Never the post-care address or the owner's account address.
create or replace function public.sms_help_studio_for_number(
  p_phone_number text
)
returns table (studio_name text, display_name text, help_contact text)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select st.name as studio_name,
         i.sms_display_name as display_name,
         case when i.sms_help_contact_confirmed_at is not null then i.sms_help_contact end as help_contact
    from public.studios st
    left join public.studio_sms_identities i on i.studio_id = st.id
   where st.id = (
           select (pg_catalog.array_agg(s.studio_id))[1]
             from public.studio_sms_senders s
            where s.phone_number = p_phone_number
              and s.status = 'active'
           having pg_catalog.count(*) = 1
         );
$$;

comment on function public.sms_help_studio_for_number(text) is
  'HON-93 (Privacy addenda C.5, D; 0429 redefines 0426). What a HELP reply to this +E.164 number may say: the studio name, the owner-confirmed texting name, and the texting contact only once the owner confirmed it (studio_sms_identities). A row only when exactly one ACTIVE sender holds the number; not affected by a studio SMS pause. No id, no client data. service_role only.';

-- create or replace keeps 0426's grants; revoke every one by name and grant service_role alone again, so this file states the posture.
revoke execute on function public.sms_help_studio_for_number(text) from public;
revoke execute on function public.sms_help_studio_for_number(text) from anon;
revoke execute on function public.sms_help_studio_for_number(text) from authenticated;
revoke execute on function public.sms_help_studio_for_number(text) from service_role;
grant execute on function public.sms_help_studio_for_number(text) to service_role;

-- ---------------------------------------------------------------------------
-- 3d. The campaign sweep's studio list (lib/sms/campaign-binding-sync.ts, the daily cron)
-- ---------------------------------------------------------------------------
-- 0191 revoked every privilege on studio_sms_senders from service_role, so the sweep cannot read the table. This definer hands out the
-- studio ids that hold an ACTIVE sender, LEAST RECENTLY ATTEMPTED first (never attempted first, ties by studio id), and stamps an attempt
-- on each one it hands out, whatever the check then does. A studio whose check keeps failing therefore rotates to the back like any
-- other, and a bounded run cannot be starved by failures. The attempt is only a rotation stamp: approval still comes only from
-- record_studio_sms_campaign_binding after a real successful check, and this function never touches a binding. 0229's applied bindings
-- table is not altered; the attempt stamps live in 0429's own table. No number, no sid, no status leaves it. service_role only.
create table public.studio_sms_campaign_sweep_attempts (
  studio_id     uuid        primary key references public.studios (id) on delete cascade,
  attempted_at  timestamptz not null
);

alter table public.studio_sms_campaign_sweep_attempts enable row level security;
alter table public.studio_sms_campaign_sweep_attempts force row level security;

revoke all on table public.studio_sms_campaign_sweep_attempts from public;
revoke all on table public.studio_sms_campaign_sweep_attempts from anon;
revoke all on table public.studio_sms_campaign_sweep_attempts from authenticated;
revoke all on table public.studio_sms_campaign_sweep_attempts from service_role;

comment on table public.studio_sms_campaign_sweep_attempts is
  'HON-93 (0429): when the daily campaign-binding sweep last handed out each studio, success or failure, so the sweep rotates through every studio. A rotation stamp only, never evidence of approval. Written only by studio_sms_campaign_sweep_batch; no role reads or writes it directly.';

create or replace function public.studio_sms_campaign_sweep_batch(
  p_limit integer
)
returns table (studio_id uuid)
language sql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
  with picked as (
    select s.studio_id
      from public.studio_sms_senders s
      left join public.studio_sms_campaign_sweep_attempts a on a.studio_id = s.studio_id
     where s.status = 'active'
     group by s.studio_id, a.attempted_at
     order by a.attempted_at asc nulls first, s.studio_id asc
     limit least(greatest(coalesce(p_limit, 0), 0), 500)
  )
  insert into public.studio_sms_campaign_sweep_attempts as t (studio_id, attempted_at)
  select p.studio_id, pg_catalog.clock_timestamp() from picked p
  on conflict (studio_id) do update set attempted_at = excluded.attempted_at
  returning t.studio_id;
$$;

comment on function public.studio_sms_campaign_sweep_batch(integer) is
  'HON-93 (0429): hands out up to p_limit (capped at 500) studios with an active SMS sender, least recently attempted first (never attempted first, ties by studio id), stamping an attempt on each. Studio ids only; never touches a campaign binding. For the daily campaign-binding sweep; service_role only.';

revoke execute on function public.studio_sms_campaign_sweep_batch(integer) from public;
revoke execute on function public.studio_sms_campaign_sweep_batch(integer) from anon;
revoke execute on function public.studio_sms_campaign_sweep_batch(integer) from authenticated;
revoke execute on function public.studio_sms_campaign_sweep_batch(integer) from service_role;
grant execute on function public.studio_sms_campaign_sweep_batch(integer) to service_role;

-- ---------------------------------------------------------------------------
-- 4. Self-check
-- ---------------------------------------------------------------------------
do $$
declare
  v_role text;
  v_fn constant text := 'public.record_studio_sms_sender_owner_consent(uuid, uuid, text, text, text, boolean, boolean, text, text, text)';
  v_fn_v text;
begin
  foreach v_role in array array['anon', 'authenticated'] loop
    if has_function_privilege(v_role, v_fn, 'execute') then
      raise exception '0429 self-check: % can execute the owner-consent writer', v_role using errcode = 'check_violation';
    end if;
  end loop;
  if not has_function_privilege('service_role', v_fn, 'execute') then
    raise exception '0429 self-check: service_role cannot execute the owner-consent writer' using errcode = 'check_violation';
  end if;
  foreach v_role in array array['anon', 'authenticated', 'service_role'] loop
    if has_table_privilege(v_role, 'public.studio_sms_sender_owner_consents', 'select, insert, update, delete, truncate, references, trigger') then
      raise exception '0429 self-check: % holds a privilege on studio_sms_sender_owner_consents', v_role using errcode = 'check_violation';
    end if;
    if has_table_privilege(v_role, 'public.studio_sms_identities', 'insert, update, delete, truncate, references, trigger')
       or (v_role <> 'service_role' and has_table_privilege(v_role, 'public.studio_sms_identities', 'select')) then
      raise exception '0429 self-check: % holds a privilege on studio_sms_identities', v_role using errcode = 'check_violation';
    end if;
    if has_table_privilege(v_role, 'public.studio_sms_campaign_sweep_attempts', 'select, insert, update, delete, truncate, references, trigger') then
      raise exception '0429 self-check: % holds a privilege on studio_sms_campaign_sweep_attempts', v_role using errcode = 'check_violation';
    end if;
    if has_table_privilege(v_role, 'public.studio_sms_sender_test_verifications', 'select, insert, update, delete, truncate, references, trigger') then
      raise exception '0429 self-check: % holds a privilege on studio_sms_sender_test_verifications', v_role using errcode = 'check_violation';
    end if;
  end loop;
  foreach v_fn_v in array array[
    'public.start_studio_sms_test_verification(uuid, uuid, text, text)',
    'public.pending_studio_sms_test_verification(uuid, uuid, uuid, text)',
    'public.approve_studio_sms_test_verification(uuid, uuid, uuid, text)',
    'public.consume_studio_sms_test_verification(uuid, uuid, uuid, text)',
    'public.purge_expired_studio_sms_test_verifications()',
    'public.studio_sms_campaign_sweep_batch(integer)'
  ] loop
    if has_function_privilege('anon', v_fn_v, 'execute') or has_function_privilege('authenticated', v_fn_v, 'execute')
       or not has_function_privilege('service_role', v_fn_v, 'execute') then
      raise exception '0429 self-check: % is not service_role only', v_fn_v using errcode = 'check_violation';
    end if;
  end loop;
  if has_function_privilege('anon', 'public.sms_help_studio_for_number(text)', 'execute')
     or has_function_privilege('authenticated', 'public.sms_help_studio_for_number(text)', 'execute')
     or not has_function_privilege('service_role', 'public.sms_help_studio_for_number(text)', 'execute') then
    raise exception '0429 self-check: sms_help_studio_for_number is not service_role only' using errcode = 'check_violation';
  end if;
end $$;

commit;
