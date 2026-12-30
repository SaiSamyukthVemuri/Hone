-- 0423 DOWN: drop the approved-sender lookup, and take the keyed-hash EXPAND step back to 0410's plaintext ledger. Roll the APPLICATION back first
-- (the send path calls the lookup; without it no studio can send). IDEMPOTENT.
--
-- REFUSES if any ledger row exists with a hash and NO plaintext: dropping the hash columns would then erase a STOP, and a person who said STOP
-- would be texted. Such rows exist only after the application has written under 0423; there is no safe automatic way back from them.
begin;
set local lock_timeout = '5s';

do $down$
begin
  if exists (
    select 1 from information_schema.columns where table_schema = 'public' and table_name = 'sms_keyword_events' and column_name = 'phone_hash'
  ) and exists (select 1 from public.sms_keyword_events where phone_e164 is null) then
    raise exception '0423 down refused: hash-only STOP/START rows exist; dropping the hash columns would lose them' using errcode = '55000';
  end if;
end;
$down$;

drop function if exists public.resolve_approved_studio_sms_sender(uuid);

drop function if exists public.sms_keyword_backfill_hashes(jsonb, text, text);
drop function if exists public.sms_keyword_backfill_counts();
drop function if exists public.sms_send_permission_facts(uuid, text, timestamptz, jsonb, text[]);
drop function if exists public.record_sms_keyword(text, text, text, text, jsonb, text, text[]);
drop function if exists public.record_sms_provider_stop(text, text, jsonb, text, text[]);
drop function if exists public.sms_stop_event_state(text, jsonb, text);
drop function if exists public.sms_phone_hash_set(jsonb);

-- the backfill audit table and its guards
drop table if exists public.sms_keyword_backfill_runs;
drop function if exists public.sms_keyword_backfill_runs_guard();

-- the append-only guard, as 0410 had it (no backfill exception)
create or replace function public.sms_keyword_events_guard()
returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  raise exception 'sms_keyword_events is append-only' using errcode = 'check_violation';
end;
$$;
revoke all privileges on function public.sms_keyword_events_guard() from public, anon, authenticated, service_role;

drop index if exists public.sms_keyword_events_hash_idx;
alter table public.sms_keyword_events drop constraint if exists sms_keyword_events_phone_identity_check;
alter table public.sms_keyword_events drop constraint if exists sms_keyword_events_hash_shape_check;
-- every row has plaintext (checked above), so phone_e164 goes back to NOT NULL.
alter table public.sms_keyword_events alter column phone_e164 set not null;
alter table public.sms_keyword_events drop column if exists phone_hash;
alter table public.sms_keyword_events drop column if exists hash_key_id;

-- 0410's functions, with their original signatures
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
revoke all privileges on function public.sms_send_permission_facts(uuid, text, timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.sms_send_permission_facts(uuid, text, timestamptz) to service_role;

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
revoke all privileges on function public.record_sms_keyword(text, text, text, text) from public, anon, authenticated, service_role;
grant execute on function public.record_sms_keyword(text, text, text, text) to service_role;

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
revoke all privileges on function public.record_sms_provider_stop(text, text) from public, anon, authenticated, service_role;
grant execute on function public.record_sms_provider_stop(text, text) to service_role;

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

comment on table public.sms_keyword_events is
  'Platform-owned, append-only ledger of inbound STOP and START, keyed (sender E.164, client phone E.164). sender NULL = a STOP whose sender is unknown (legacy backfill or an unusable To). Written only by record_sms_keyword, read only by sms_send_permission_facts (service_role). Survives client erasure and studio closure by design.';

commit;
