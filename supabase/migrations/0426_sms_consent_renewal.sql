-- ---------------------------------------------------------------------------
-- 0426 -- RENEWED SMS CONSENT: THE VERSION READ, AND THE PRACTITIONER-REQUESTED SOURCE (HON-93)
-- ---------------------------------------------------------------------------
--
-- The v3 opt-in wording names the STUDIO as the sender. Every stored consent is kept exactly as given -- its text,
-- version and time are never rewritten. last_version is reported so the application can decide renewal for a future wording change;
-- today it decides none: lib/sms/consent-ledger.ts RENEWAL_REQUIRED_VERSIONS is empty, and v2 consent stays valid (owner, 12 Dec). For that:
--
--   1. sms_send_permission_facts reports, per consent purpose, `last_version`: the wording version of that purpose's LATEST row. 0423's body
--      is otherwise unchanged (tests/migrations/sms-consent-renewal-0426.test.ts pins "unchanged" against 0423's text), except that the
--      studio's clients are compared by clients.sms_phone, the canonical number the database stores with each of them (0199).
--   2. sms_consent_events.source accepts 'practitioner_requested' beside 'public_booking' and 0409's 'legacy_client_row' (option A, kept):
--      the client's own submit on a signed, expiring link their practitioner sent. A practitioner never records consent for a client; the row is written only by the client's submit.
--   3. record_sms_consent takes the source as an explicit argument. The 6-argument form stays, as a wrapper that writes public_booking
--      through the 7-argument form: it is #1941's booking call, so a client who books while 0426 is applied ahead of #1997's deploy still
--      gets a ledger row. It was only ever the booking form's writer, so it names no new source. Both forms are service_role only.
--   4. sms_help_studio_for_number: what a HELP reply to a studio's number may say. 0191 revoked every
--      privilege on studio_sms_senders from service_role, so the route cannot read the table; this definer returns the studio's name (and,
--      after #2012, its display name and confirmed contact) only when exactly one ACTIVE sender holds the number. Not affected by 0427's
--      pause. service_role only. Reads; writes nothing.
--
-- NO ROW IS WRITTEN OR CHANGED. 0409 and 0410 are not hosted, so nothing in production depends on the shapes replaced here; this is a new
-- file because 0409 and 0423 are already reviewed and carried on open branches.
-- ORDER: deploy-first-compatible (the old and the new application both work whether or not this migration is in production; the receipt names the tests that prove it)

begin;
set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1. The source check, under 0409's stored (column-derived) name
-- ---------------------------------------------------------------------------
alter table public.sms_consent_events drop constraint if exists sms_consent_events_source_check;
alter table public.sms_consent_events add constraint sms_consent_events_source_check check (source in ('public_booking', 'legacy_client_row', 'practitioner_requested'));

-- ---------------------------------------------------------------------------
-- 2. record_sms_consent with an explicit source (0409's body otherwise)
-- ---------------------------------------------------------------------------
create or replace function public.record_sms_consent(
  p_studio_id       uuid,
  p_client_id       uuid,
  p_agreed_phone    text,
  p_purposes        public.sms_consent_purpose[],
  p_wording_text    text,
  p_wording_version text,
  p_source          text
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
  -- HON-93 0426: where the agreement was given. 'practitioner_requested' is the client's OWN submit on a signed link the practitioner sent;
  -- nothing here lets a practitioner mark consent for a client.
  if p_source is null or p_source not in ('public_booking', 'practitioner_requested') then
    raise exception 'record_sms_consent: the source must be public_booking or practitioner_requested' using errcode = '22023';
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
  select p_studio_id, p_client_id, v_phone, p.purpose, p_source, p_wording_text, p_wording_version
    from (select distinct unnest(p_purposes) as purpose) p;
  get diagnostics v_rows = row_count;
  return v_rows;
end;
$$;

-- Supabase's ALTER DEFAULT PRIVILEGES grants EXECUTE to anon, authenticated AND service_role at function-create time; every one is revoked
-- by name first, then service_role alone is granted.
revoke execute on function public.record_sms_consent(uuid, uuid, text, public.sms_consent_purpose[], text, text, text) from public;
revoke execute on function public.record_sms_consent(uuid, uuid, text, public.sms_consent_purpose[], text, text, text) from anon;
revoke execute on function public.record_sms_consent(uuid, uuid, text, public.sms_consent_purpose[], text, text, text) from authenticated;
revoke execute on function public.record_sms_consent(uuid, uuid, text, public.sms_consent_purpose[], text, text, text) from service_role;
grant execute on function public.record_sms_consent(uuid, uuid, text, public.sms_consent_purpose[], text, text, text) to service_role;

comment on function public.record_sms_consent(uuid, uuid, text, public.sms_consent_purpose[], text, text, text) is
  'Records a client''s SMS consent for each purpose, bound to the studio and to the client''s own stored number (normalized), with the exact wording, its version and where it was given (public_booking, or practitioner_requested: the client''s own submit on a link the practitioner sent). Append-only. Server path (service_role) only.';

-- 0409's 6-argument form, replaced in place (its grants carry over) by a wrapper: #1941's booking code calls it, and it only ever wrote
-- public_booking. Restated grants below are the same set.
create or replace function public.record_sms_consent(
  p_studio_id       uuid,
  p_client_id       uuid,
  p_agreed_phone    text,
  p_purposes        public.sms_consent_purpose[],
  p_wording_text    text,
  p_wording_version text
) returns integer
language sql
security invoker
set search_path = pg_catalog, pg_temp
as $$
  select public.record_sms_consent(p_studio_id, p_client_id, p_agreed_phone, p_purposes, p_wording_text, p_wording_version, 'public_booking');
$$;

revoke execute on function public.record_sms_consent(uuid, uuid, text, public.sms_consent_purpose[], text, text) from public;
revoke execute on function public.record_sms_consent(uuid, uuid, text, public.sms_consent_purpose[], text, text) from anon;
revoke execute on function public.record_sms_consent(uuid, uuid, text, public.sms_consent_purpose[], text, text) from authenticated;
revoke execute on function public.record_sms_consent(uuid, uuid, text, public.sms_consent_purpose[], text, text) from service_role;
grant execute on function public.record_sms_consent(uuid, uuid, text, public.sms_consent_purpose[], text, text) to service_role;

comment on function public.record_sms_consent(uuid, uuid, text, public.sms_consent_purpose[], text, text) is
  'The booking form''s consent writer from before the source argument: records public_booking through the 7-argument form. Server path (service_role) only.';

-- ---------------------------------------------------------------------------
-- 3. sms_send_permission_facts with last_version (0423's body otherwise)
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
               'verified_after_row_stamp', coalesce(c.last_verified_at > p_row_stop_at, false),
               -- HON-93 0426: the wording version of this purpose's LATEST consent row (the application decides renewal)
               'last_version', c.last_version))
        from (
          select e.purpose::text as purpose, max(e.created_at) as last_at,
                 max(e.created_at) filter (where e.phone_verified_at is not null) as last_verified_at,
                 (pg_catalog.array_agg(e.wording_version order by e.created_at desc, e.id desc))[1] as last_version
            from public.sms_consent_events e join public.sms_client_consent_bindings b on b.event_id = e.id and b.client_id = e.client_id
           where v.phone is not null and e.studio_id = p_studio_id and e.phone_e164 = v.phone
           group by e.purpose
        ) c
    ), '[]'::jsonb),
    'unworded_consent', exists (
      select 1 from public.clients c
       where v.phone is not null and c.studio_id = p_studio_id and c.sms_consent_at is not null
         and c.sms_phone = v.phone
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

revoke execute on function public.sms_send_permission_facts(uuid, text, timestamptz, jsonb, text[]) from public;
revoke execute on function public.sms_send_permission_facts(uuid, text, timestamptz, jsonb, text[]) from anon;
revoke execute on function public.sms_send_permission_facts(uuid, text, timestamptz, jsonb, text[]) from authenticated;
revoke execute on function public.sms_send_permission_facts(uuid, text, timestamptz, jsonb, text[]) from service_role;
grant execute on function public.sms_send_permission_facts(uuid, text, timestamptz, jsonb, text[]) to service_role;

-- ---------------------------------------------------------------------------
-- 4. HELP: the studio for a sender number (0423's resolver pattern)
-- ---------------------------------------------------------------------------
-- Returns ONLY what a HELP reply may say: the studio's name, and its display name and owner-confirmed texting contact. On this tree the
-- last two are always null (they arrive with #2012's studio_sms_identities, which redefines this body and returns a contact only once the
-- owner confirmed it). No studio id, no client data. A row only for exactly one ACTIVE sender holding the number. It deliberately does NOT
-- go through resolve_approved_studio_sms_sender, which 0427 makes return nothing for a paused studio: HELP keeps answering while paused.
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
         null::text as display_name,
         null::text as help_contact
    from public.studios st
   where st.id = (
           select (pg_catalog.array_agg(s.studio_id))[1]
             from public.studio_sms_senders s
            where s.phone_number = p_phone_number
              and s.status = 'active'
           having pg_catalog.count(*) = 1
         );
$$;

comment on function public.sms_help_studio_for_number(text) is
  'HON-93. What a HELP reply to this +E.164 number may say: the studio name, display name and owner-confirmed texting contact (the last two null until #2012). A row only when exactly one ACTIVE sender holds the number; not affected by a studio SMS pause. No id, no client data. service_role only.';

-- Supabase's ALTER DEFAULT PRIVILEGES grants EXECUTE to anon, authenticated AND service_role at function-create time; every one is revoked
-- by name first, then service_role alone is granted.
revoke execute on function public.sms_help_studio_for_number(text) from public;
revoke execute on function public.sms_help_studio_for_number(text) from anon;
revoke execute on function public.sms_help_studio_for_number(text) from authenticated;
revoke execute on function public.sms_help_studio_for_number(text) from service_role;
grant execute on function public.sms_help_studio_for_number(text) to service_role;

-- ---------------------------------------------------------------------------
-- 5. In-file self-check
-- ---------------------------------------------------------------------------
do $$
declare
  v_role text;
  v_fn   text;
begin
  foreach v_fn in array array['public.record_sms_consent(uuid, uuid, text, public.sms_consent_purpose[], text, text, text)', 'public.record_sms_consent(uuid, uuid, text, public.sms_consent_purpose[], text, text)', 'public.sms_send_permission_facts(uuid, text, timestamptz, jsonb, text[])', 'public.sms_help_studio_for_number(text)'] loop
    foreach v_role in array array['anon', 'authenticated'] loop
      if has_function_privilege(v_role, v_fn, 'execute') then
        raise exception '0426 self-check: % can execute %', v_role, v_fn using errcode = 'check_violation';
      end if;
    end loop;
    if not has_function_privilege('service_role', v_fn, 'execute') then
      raise exception '0426 self-check: service_role cannot execute %', v_fn using errcode = 'check_violation';
    end if;
  end loop;
  foreach v_role in array array['anon', 'authenticated', 'service_role'] loop
    if has_table_privilege(v_role, 'public.sms_consent_events', 'select, insert, update, delete, truncate, references, trigger') then
      raise exception '0426 self-check: % holds a privilege on sms_consent_events', v_role using errcode = 'check_violation';
    end if;
  end loop;
end $$;

commit;
