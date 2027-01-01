-- ===========================================================================
-- 0409: A CLIENT'S SMS CONSENT IS RECORDED PER STUDIO + PHONE + PURPOSE, WITH THE WORDING (texting self-serve PR1)
-- ===========================================================================
--
-- The problem. clients.sms_consent_at records THAT a client agreed to texts. It records no number, no purpose and no wording, so a
-- corrected or replaced phone inherits a consent never given for it, and a later START (0410) has no way to know what the client agreed to.
--
-- Consent events bind the client, studio, E.164 number, purpose, wording and time.
-- A client stamp does not establish phone continuity. Existing stamps and historical
-- records are unchanged. Without current proof, use email and seek personal opt-in.
-- The existing 0211 guard remains intact. 0410 reads only active associations.
-- Rollback must preserve every agreement. Stop if evidence exists.
-- ROLLBACK: supabase/rollbacks/0409_sms_consent_ledger.down.sql (after 0410's down file).
-- ===========================================================================
-- ORDER: apply this BEFORE the application change ships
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
  'Append-only consent evidence. Only a current binding authorizes the agreed client, studio, phone and purpose. No direct API access.';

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
-- 4. Phone-bound consent (30 Dec 2026). Only the writer above and its 0426 successor
-- have the agreed number under the client lock. A stamp, import, sent message or
-- historical booking alone cannot establish that fact. Never infer one at rollout.
-- The ledger stays append-only. A change of number retires the active association
-- even on A -> B -> A. Formatting changes and other clients' decisions survive.
create table if not exists public.sms_client_consent_bindings (
  event_id uuid primary key references public.sms_consent_events (id) on delete cascade,
  client_id uuid not null references public.clients (id) on delete cascade
);
create index if not exists sms_client_consent_bindings_client_idx
  on public.sms_client_consent_bindings (client_id);
alter table public.sms_client_consent_bindings enable row level security;
alter table public.sms_client_consent_bindings force row level security;
revoke all on public.sms_client_consent_bindings from public, anon, authenticated, service_role;

create or replace function public.sms_bind_current_consent()
returns trigger language plpgsql security definer
set search_path = pg_catalog, pg_temp as $$
begin
  if new.source <> 'legacy_client_row' then
    perform 1 from public.clients c
     where c.id = new.client_id and c.studio_id = new.studio_id
       and public.sms_normalized_phone(c.phone) = new.phone_e164
       for share;
    if found then
      insert into public.sms_client_consent_bindings (event_id, client_id)
      values (new.id, new.client_id);
    end if;
  end if;
  return new;
end $$;
revoke all privileges on function public.sms_bind_current_consent() from public, anon, authenticated, service_role;
drop trigger if exists sms_bind_current_consent on public.sms_consent_events;
create trigger sms_bind_current_consent after insert on public.sms_consent_events
  for each row execute function public.sms_bind_current_consent();

create or replace function public.sms_end_client_consent()
returns trigger language plpgsql security definer
set search_path = pg_catalog, pg_temp as $$
begin
  if old.studio_id is distinct from new.studio_id
     or public.sms_normalized_phone(old.phone) is distinct from public.sms_normalized_phone(new.phone) then
    delete from public.sms_client_consent_bindings where client_id = old.id;
  end if;
  return new;
end $$;
revoke all privileges on function public.sms_end_client_consent() from public, anon, authenticated, service_role;
-- One statement, no drop first: a drop needs ACCESS EXCLUSIVE on clients while this file already holds a weaker lock on it,
-- and a booking that has read clients and now wants to write it then deadlocks with this file.
create or replace trigger sms_end_client_consent after update on public.clients
  for each row when (old.phone is distinct from new.phone or old.studio_id is distinct from new.studio_id)
  execute function public.sms_end_client_consent();

-- Phone-wide STOP and sender scope are still checked separately. For deliveries,
-- resolve the client from the studio's appointment instead of trusting a supplied ID.
create or replace function public.sms_client_consent_version(
  p_studio_id uuid, p_phone text, p_purpose public.sms_consent_purpose,
  p_client_id uuid default null, p_appointment_id uuid default null
) returns text language sql stable security definer
set search_path = pg_catalog, pg_temp as $$
  select coalesce((
    select e.wording_version
      from public.sms_client_consent_bindings b
      join public.sms_consent_events e on e.id = b.event_id and e.client_id = b.client_id
      join public.clients c on c.id = b.client_id and c.studio_id = e.studio_id
     where c.studio_id = p_studio_id and c.archived_at is null
       and b.client_id = case when p_appointment_id is null then p_client_id
         when p_client_id is null then (select a.client_id from public.appointments a
           where a.id = p_appointment_id and a.studio_id = p_studio_id) end
       and e.purpose = p_purpose and e.phone_e164 = public.sms_normalized_phone(p_phone)
       and e.phone_e164 = public.sms_normalized_phone(c.phone)
       and e.source <> 'legacy_client_row'
     order by e.created_at desc, e.id desc limit 1
  ), '');
$$;
revoke all privileges on function public.sms_client_consent_version(uuid, text, public.sms_consent_purpose, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.sms_client_consent_version(uuid, text, public.sms_consent_purpose, uuid, uuid)
  to service_role;

-- ---------------------------------------------------------------------------
-- 5. Check access and reject any attempt to infer consent.
-- ---------------------------------------------------------------------------
do $$
declare
  v_role text;
  v_fn constant text := 'public.record_sms_consent(uuid, uuid, text, public.sms_consent_purpose[], text, text)';
  v_read constant text := 'public.sms_client_consent_version(uuid, text, public.sms_consent_purpose, uuid, uuid)';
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
    if has_table_privilege(v_role, 'public.sms_client_consent_bindings', 'select, insert, update, delete, truncate, references, trigger')
       or has_function_privilege(v_role, 'public.sms_bind_current_consent()', 'execute')
       or has_function_privilege(v_role, 'public.sms_end_client_consent()', 'execute')
       or has_function_privilege(v_role, v_read, 'execute') is distinct from (v_role = 'service_role') then
      raise exception '0409 self-check: unexpected binding access for %', v_role using errcode = 'check_violation';
    end if;
  end loop;
  if exists (select 1 from public.sms_consent_events where source = 'legacy_client_row') then
    raise exception '0409 self-check: client stamps cannot establish phone consent' using errcode = 'check_violation';
  end if;
end $$;

commit;
