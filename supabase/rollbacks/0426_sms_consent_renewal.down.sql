-- 0426 DOWN: back to 0409's record_sms_consent (source fixed to public_booking) and 0423's sms_send_permission_facts (no last_version).
-- Roll the APPLICATION back first: the 0426 application calls the 7-argument writer and reads last_version. IDEMPOTENT.
--
-- REFUSES while any practitioner_requested consent row exists: narrowing the check would fail on it, and deleting a client's own consent is
-- never a rollback step. Such rows exist only after a client has used a renewal link under 0426.
begin;
set local lock_timeout = '5s';

-- 0426 section 4: the HELP lookup (no other object depends on it).
drop function if exists public.sms_help_studio_for_number(text);

do $down$
begin
  if exists (select 1 from public.sms_consent_events where source = 'practitioner_requested') then
    raise exception '0426 down refused: practitioner_requested consent rows exist' using errcode = '55000';
  end if;
end;
$down$;

drop function if exists public.record_sms_consent(uuid, uuid, text, public.sms_consent_purpose[], text, text, text);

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

revoke execute on function public.record_sms_consent(uuid, uuid, text, public.sms_consent_purpose[], text, text) from public;
revoke execute on function public.record_sms_consent(uuid, uuid, text, public.sms_consent_purpose[], text, text) from anon;
revoke execute on function public.record_sms_consent(uuid, uuid, text, public.sms_consent_purpose[], text, text) from authenticated;
revoke execute on function public.record_sms_consent(uuid, uuid, text, public.sms_consent_purpose[], text, text) from service_role;
grant execute on function public.record_sms_consent(uuid, uuid, text, public.sms_consent_purpose[], text, text) to service_role;

comment on function public.record_sms_consent(uuid, uuid, text, public.sms_consent_purpose[], text, text) is
  'Records a client''s SMS consent for each purpose, bound to the studio and to the client''s own stored number (normalized), with the exact wording and version. Append-only. Server path (service_role) only.';

alter table public.sms_consent_events drop constraint if exists sms_consent_events_source_check;
alter table public.sms_consent_events add constraint sms_consent_events_source_check check (source in ('public_booking', 'legacy_client_row'));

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

revoke execute on function public.sms_send_permission_facts(uuid, text, timestamptz, jsonb, text[]) from public;
revoke execute on function public.sms_send_permission_facts(uuid, text, timestamptz, jsonb, text[]) from anon;
revoke execute on function public.sms_send_permission_facts(uuid, text, timestamptz, jsonb, text[]) from authenticated;
revoke execute on function public.sms_send_permission_facts(uuid, text, timestamptz, jsonb, text[]) from service_role;
grant execute on function public.sms_send_permission_facts(uuid, text, timestamptz, jsonb, text[]) to service_role;

commit;
