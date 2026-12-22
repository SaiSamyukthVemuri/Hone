-- ===========================================================================
-- 0409: A CLIENT'S SMS CONSENT IS RECORDED PER STUDIO + PHONE + PURPOSE, WITH THE WORDING (texting self-serve PR1)
-- ===========================================================================
--
-- The problem. clients.sms_consent_at records THAT a client agreed to texts. It records no number, no purpose and no wording, so a
-- corrected or replaced phone inherits a consent never given for it, and a later START (0410) has no way to know what the client agreed to.
--
-- What this adds.
--   1. sms_consent_purpose: a closed enum of what a client can agree to. Today 'appointment_confirmations' and 'appointment_reminders';
--      extendable later (studio waitlist texts) with `alter type ... add value`.
--   2. sms_consent_events: an append-only ledger, one row per (studio, E.164 phone, purpose) agreement, with the exact wording text the
--      client saw, its version, the source and the time. Current consent for (studio, phone, purpose) is "a row exists". A phone change is
--      covered by construction: the new number has no rows.
--   3. record_sms_consent: the ONE writer (SECURITY DEFINER, service_role only). Studio members, anon and authenticated cannot create
--      consent (no table privilege, RLS forced, no policy; 0211's guard on clients is untouched and keeps its intent).
--   4. Existing valid recorded consent carries over, with no expiry (owner decision, 11 Dec 2026, option A; replaces the 4 Dec no-backfill rule and
--      the 60-day grace window). "Valid recorded consent" is exactly a public.clients row with:
--        sms_consent_at IS NOT NULL and sms_consent_source = 'public_booking'  -- 0211's census: the booking form (0204 command, or the
--                                                                               -- booking action's stamp) is the only writer of client consent;
--                                                                               -- 'practitioner' and 'import' were never written and are not carried
--        sms_opted_out_at IS NULL and sms_opt_out_source IS NULL               -- no STOP and no withdrawal on the row
--        sms_normalized_phone(phone) IS NOT NULL                               -- a sendable number on the row
--        and NO opted-out client row or waitlist entry, at any studio, for the same normalized phone (a STOP or a withdrawal anywhere
--        for that phone blocks today, phone-wide; consent is never created over it).
--      Each such row gets one ledger row per purpose (appointment_confirmations and appointment_reminders: both booking checkbox labels,
--      before and after #1689, read "Text me appointment confirmations and reminders"), at the client's studio, for the phone on the row
--      at apply time (no client phone history exists), source 'legacy_client_row', created_at = the row's sms_consent_at, unverified.
--      The wording text says it was carried over; it does not claim to be the verbatim text the client saw. Deterministic (no now()),
--      and idempotent (a client that already has a legacy row gets none). The client rows are neither changed nor deleted. Any other
--      row-only consent stays unsendable (`needs_fresh_consent`).
--
-- Ported from draft #1718 (0368): the append-only guard pattern, the revoke-then-grant pattern and the in-file self-check. NOT ported:
-- clients.sms_consent_phone, its binding trigger and the clients_sms_permission_guard rewrite (a ledger keyed by phone makes them
-- unnecessary, and 0211's guard stays byte-for-byte as it is).
--
-- Reads (the send-time facts) are 0410's sms_send_permission_facts.
--
-- OWNERSHIP. Runs as the migration owner. Creates one type, one table, two functions and two triggers; reads clients and
-- new_client_waitlist_entries for the carry-over and changes no existing row.
-- ROLLBACK: supabase/rollbacks/0409_sms_consent_ledger.down.sql (after 0410's down file).
-- ===========================================================================
-- ORDER: deploy-first-compatible (the old and the new application both work whether or not this migration is in production; the receipt names the tests that prove it)
begin;
set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1. The purpose vocabulary
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                  where n.nspname = 'public' and t.typname = 'sms_consent_purpose') then
    create type public.sms_consent_purpose as enum ('appointment_confirmations', 'appointment_reminders');
  end if;
end $$;

comment on type public.sms_consent_purpose is
  'What a client can agree to receive by SMS from a studio. A closed set; extend with alter type add value (e.g. studio waitlist texts).';

-- ---------------------------------------------------------------------------
-- 2. The ledger
-- ---------------------------------------------------------------------------
create table if not exists public.sms_consent_events (
  id              uuid primary key default gen_random_uuid(),
  studio_id       uuid not null references public.studios (id) on delete cascade,
  client_id       uuid not null references public.clients (id) on delete cascade,
  phone_e164      text not null check (phone_e164 ~ '^\+[0123456789]{8,15}$'),
  purpose         public.sms_consent_purpose not null,
  source          text not null check (source in ('public_booking', 'legacy_client_row')),
  -- The exact wording the client saw, and its version. Required: a consent without them is not a consent here.
  wording_text    text not null check (length(wording_text) between 1 and 4000),
  wording_version text not null check (wording_version ~ '^[a-z0-9_]{1,64}$'),
  -- Proof the client controls this phone number when they consented (owner decision, 4 Dec 2026). NULL = unverified. Only a verified consent can
  -- lift a legacy shared-number STOP (0410). record_sms_consent never sets these: the public booking path cannot claim verification;
  -- only a future server-side verification command ("verified re-consent", e.g. Twilio Verify) may write a verified event.
  phone_verified_at   timestamptz,
  verification_method text check (verification_method is null or verification_method in ('sms_otp')),
  created_at      timestamptz not null default pg_catalog.now(),
  constraint sms_consent_events_verification_check check ((phone_verified_at is null) = (verification_method is null))
);

create index if not exists sms_consent_events_lookup_idx
  on public.sms_consent_events (studio_id, phone_e164, purpose);
create index if not exists sms_consent_events_client_idx
  on public.sms_consent_events (client_id);

alter table public.sms_consent_events enable row level security;
alter table public.sms_consent_events force row level security;
revoke all on public.sms_consent_events from public, anon, authenticated, service_role;

comment on table public.sms_consent_events is
  'Append-only SMS consent ledger: one row per (studio, E.164 phone, purpose) agreement, with the exact wording, its version, the source and the time. Current consent = a row exists. Written only by record_sms_consent (service_role); read only by sms_send_permission_facts. No policy: no API role reads or writes it. Deleted only with its client or studio.';

-- Append-only: the one allowed delete is the cascade from the client or studio row (its parent is already gone).
create or replace function public.sms_consent_events_guard()
returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_op = 'DELETE'
     and (not exists (select 1 from public.clients c where c.id = old.client_id)
          or not exists (select 1 from public.studios s where s.id = old.studio_id)) then
    return old;
  end if;
  raise exception 'sms_consent_events is append-only' using errcode = 'check_violation';
end;
$$;

drop trigger if exists sms_consent_events_row_guard on public.sms_consent_events;
create trigger sms_consent_events_row_guard before update or delete on public.sms_consent_events
  for each row execute function public.sms_consent_events_guard();
drop trigger if exists sms_consent_events_truncate_guard on public.sms_consent_events;
create trigger sms_consent_events_truncate_guard before truncate on public.sms_consent_events
  for each statement execute function public.sms_consent_events_guard();

revoke all privileges on function public.sms_consent_events_guard() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. The one writer
-- ---------------------------------------------------------------------------
-- The client must belong to the studio, and the consent binds to the phone the client AGREED with (p_agreed_phone, the number submitted
-- with the agreement). It is recorded only when that number, normalized, is the client's stored number at write time, read under a row
-- lock: if a practitioner changed the phone between the booking's read and this call, NOTHING is recorded and 0 is returned (no error;
-- the booking is unaffected). The caller can never record a consent for a number the client row does not hold. One row per distinct
-- purpose. Returns the number of rows written. It takes no verification
-- argument and always writes an UNVERIFIED event (phone_verified_at NULL): the booking form proves nothing about who holds the phone.
create or replace function public.record_sms_consent(
  p_studio_id       uuid,
  p_client_id       uuid,
  p_agreed_phone    text,
  p_purposes        public.sms_consent_purpose[],
  p_wording_text    text,
  p_wording_version text
) returns integer
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_phone text;
  v_rows  integer;
begin
  if p_studio_id is null or p_client_id is null then
    raise exception 'record_sms_consent: studio and client are required' using errcode = '22023';
  end if;
  if p_purposes is null or pg_catalog.cardinality(p_purposes) = 0 or pg_catalog.array_position(p_purposes, null) is not null then
    raise exception 'record_sms_consent: at least one purpose, none null' using errcode = '22023';
  end if;
  if p_wording_text is null or length(p_wording_text) not between 1 and 4000
     or p_wording_version is null or p_wording_version !~ '^[a-z0-9_]{1,64}$' then
    raise exception 'record_sms_consent: the exact wording and its version are required' using errcode = '22023';
  end if;

  select public.sms_normalized_phone(c.phone) into v_phone
    from public.clients c
   where c.id = p_client_id and c.studio_id = p_studio_id
   for share;
  if not found then
    raise exception 'record_sms_consent: no such client at this studio' using errcode = 'P0002';
  end if;
  if v_phone is null then
    raise exception 'record_sms_consent: the client has no sendable number' using errcode = '22023';
  end if;
  -- The number agreed with must still be the number on file; otherwise the agreement is not for this number.
  if public.sms_normalized_phone(coalesce(p_agreed_phone, '')) is distinct from v_phone then
    return 0;
  end if;

  insert into public.sms_consent_events (studio_id, client_id, phone_e164, purpose, source, wording_text, wording_version)
  select p_studio_id, p_client_id, v_phone, p.purpose, 'public_booking', p_wording_text, p_wording_version
    from (select distinct unnest(p_purposes) as purpose) p;
  get diagnostics v_rows = row_count;
  return v_rows;
end;
$$;

revoke all privileges on function public.record_sms_consent(uuid, uuid, text, public.sms_consent_purpose[], text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.record_sms_consent(uuid, uuid, text, public.sms_consent_purpose[], text, text) to service_role;

comment on function public.record_sms_consent(uuid, uuid, text, public.sms_consent_purpose[], text, text) is
  'Records a client''s SMS consent for each purpose, bound to the studio and to the client''s own stored number (normalized), with the exact wording and version. Append-only. Server path (service_role) only.';

-- ---------------------------------------------------------------------------
-- 4. Existing valid recorded consent carries over (option A; the definition is in the header, item 4).
-- ---------------------------------------------------------------------------
insert into public.sms_consent_events (studio_id, client_id, phone_e164, purpose, source, wording_text, wording_version, created_at)
select c.id_studio, c.id, c.e164, p.purpose, 'legacy_client_row',
       'Carried over from the client record (clients.sms_consent_at, source public_booking): agreed on the booking form to appointment confirmations and reminders.',
       'legacy_client_row_v1', c.sms_consent_at
  from (
    select c.id, c.studio_id as id_studio, public.sms_normalized_phone(c.phone) as e164, c.sms_consent_at
      from public.clients c
     where c.sms_consent_at is not null
       and c.sms_consent_source = 'public_booking'
       and c.sms_opted_out_at is null
       and c.sms_opt_out_source is null
  ) c
  cross join (values ('appointment_confirmations'::public.sms_consent_purpose), ('appointment_reminders'::public.sms_consent_purpose)) p (purpose)
 where c.e164 is not null
   and not exists (
     select 1 from public.clients o
      where (o.sms_opted_out_at is not null or o.sms_opt_out_source is not null)
        and public.sms_normalized_phone(o.phone) = c.e164)
   and not exists (
     select 1 from public.new_client_waitlist_entries w
      where (w.sms_opted_out_at is not null or w.sms_opt_out_source is not null)
        and public.sms_normalized_phone(w.phone) = c.e164)
   and not exists (
     select 1 from public.sms_consent_events e
      where e.client_id = c.id and e.source = 'legacy_client_row')
 order by c.id, p.purpose;

-- ---------------------------------------------------------------------------
-- 5. In-file self-check: grants exactly as stated, and the carry-over is exactly the definition.
-- ---------------------------------------------------------------------------
do $$
declare
  v_role text;
  v_fn constant text := 'public.record_sms_consent(uuid, uuid, text, public.sms_consent_purpose[], text, text)';
begin
  foreach v_role in array array['anon', 'authenticated'] loop
    if has_function_privilege(v_role, v_fn, 'execute') then
      raise exception '0409 self-check: % can execute record_sms_consent', v_role using errcode = 'check_violation';
    end if;
  end loop;
  if not has_function_privilege('service_role', v_fn, 'execute') then
    raise exception '0409 self-check: service_role cannot execute record_sms_consent' using errcode = 'check_violation';
  end if;
  foreach v_role in array array['anon', 'authenticated', 'service_role'] loop
    if has_table_privilege(v_role, 'public.sms_consent_events', 'select, insert, update, delete, truncate, references, trigger') then
      raise exception '0409 self-check: % holds a privilege on sms_consent_events', v_role using errcode = 'check_violation';
    end if;
  end loop;
  if exists (select 1 from public.sms_consent_events where source <> 'legacy_client_row') then
    raise exception '0409 self-check: the only rows before any booking are carried-over consents' using errcode = 'check_violation';
  end if;
  if exists (
    select 1 from public.sms_consent_events e
      join public.clients c on c.id = e.client_id
     where c.sms_opted_out_at is not null or c.sms_opt_out_source is not null or c.sms_consent_source is distinct from 'public_booking'
        or c.sms_consent_at is distinct from e.created_at or c.studio_id <> e.studio_id
        or public.sms_normalized_phone(c.phone) is distinct from e.phone_e164
        or exists (select 1 from public.clients o where (o.sms_opted_out_at is not null or o.sms_opt_out_source is not null)
                                                    and public.sms_normalized_phone(o.phone) = e.phone_e164)
        or exists (select 1 from public.new_client_waitlist_entries w where (w.sms_opted_out_at is not null or w.sms_opt_out_source is not null)
                                                                       and public.sms_normalized_phone(w.phone) = e.phone_e164)
  ) then
    raise exception '0409 self-check: a carried-over consent falls outside the definition' using errcode = 'check_violation';
  end if;
  if exists (
    select 1 from public.clients c
     where c.sms_consent_at is not null and c.sms_consent_source = 'public_booking'
       and c.sms_opted_out_at is null and c.sms_opt_out_source is null
       and public.sms_normalized_phone(c.phone) is not null
       and not exists (select 1 from public.clients o where (o.sms_opted_out_at is not null or o.sms_opt_out_source is not null)
                                                       and public.sms_normalized_phone(o.phone) = public.sms_normalized_phone(c.phone))
       and not exists (select 1 from public.new_client_waitlist_entries w where (w.sms_opted_out_at is not null or w.sms_opt_out_source is not null)
                                                                          and public.sms_normalized_phone(w.phone) = public.sms_normalized_phone(c.phone))
       and not exists (select 1 from public.sms_consent_events e where e.client_id = c.id)
  ) then
    raise exception '0409 self-check: a client with valid recorded consent was not carried over' using errcode = 'check_violation';
  end if;
  if exists (select e.client_id from public.sms_consent_events e group by e.client_id having count(*) <> 2) then
    raise exception '0409 self-check: each carried-over client has exactly one row per purpose' using errcode = 'check_violation';
  end if;
end $$;

commit;
