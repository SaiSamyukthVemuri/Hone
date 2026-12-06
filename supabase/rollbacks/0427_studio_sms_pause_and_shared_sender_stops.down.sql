-- 0427 DOWN: remove the studio SMS pause and restore 0423's resolve_approved_studio_sms_sender and 0426's sms_send_permission_facts
-- byte for byte. IDEMPOTENT.
--
-- REFUSES while any studio is paused: dropping the pause would silently resume that studio's texts. Resume it first
-- (set_studio_sms_pause(..., false, ...)), with a reason, so the history records who lifted it.
--
-- AFTER THIS ROLLBACK a STOP sent to Hone's shared number blocks only that number again (0423 behaviour), so a client who sent STOP
-- there could be texted from their studio's own number, and the platform-number list (and its refusal) is gone. Roll back only with
-- that understood.
begin;
set local lock_timeout = '5s';

do $down$
begin
  if to_regclass('public.studio_sms_pause_events') is not null and exists (
    select 1 from public.studios s where public.studio_sms_paused(s.id)
  ) then
    raise exception '0427 down refused: a studio is paused; resume it first so the history records who lifted it' using errcode = '55000';
  end if;
end;
$down$;

drop trigger if exists studio_sms_senders_refuse_platform_number on public.studio_sms_senders;
drop function if exists public.studio_sms_senders_refuse_platform_number();
drop function if exists public.register_sms_platform_number(text, text, text);

drop function if exists public.set_studio_sms_pause(uuid, boolean, text, text);
drop function if exists public.studio_sms_pause_state(uuid);

-- 0423's resolver, restored before the helper it no longer calls is dropped.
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
     and b.messaging_service_sid = s.messaging_service_sid;
$$;

comment on function public.resolve_approved_studio_sms_sender(uuid) is
  'HON-93. The APPROVED sender a studio''s outbound SMS must leave from: its messaging_service_sid AND its number. Approved = status active AND the sender''s 0229 campaign binding is verified for the same number and Messaging Service. Zero rows means no approved sender, so the studio sends no SMS (no Hone-wide fallback). Returns a set so a broken one-live-sender invariant surfaces as ambiguity. service_role only.';

-- Supabase's ALTER DEFAULT PRIVILEGES grants EXECUTE to anon, authenticated AND
-- service_role at function-create time; every one is revoked by name first.
revoke execute on function public.resolve_approved_studio_sms_sender(uuid) from public;
revoke execute on function public.resolve_approved_studio_sms_sender(uuid) from anon;
revoke execute on function public.resolve_approved_studio_sms_sender(uuid) from authenticated;
revoke execute on function public.resolve_approved_studio_sms_sender(uuid) from service_role;
grant execute on function public.resolve_approved_studio_sms_sender(uuid) to service_role;

drop function if exists public.studio_sms_paused(uuid);
drop table if exists public.studio_sms_pause_events;
drop function if exists public.studio_sms_pause_events_guard();

-- 0426's facts (0423's body plus last_version), restored.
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
  )
  from v
  );
end;
$$;

comment on function public.sms_send_permission_facts(uuid, text, timestamptz, jsonb, text[]) is
  'The ONE reader of the consent and STOP/START ledgers for one (studio, phone). With hashes it matches the keyword ledger by plaintext or by (key id, hash) under any key in the keyring, reports keyring_gap (fail closed) when a row is hashed under a key the caller lacks, and stamp_explained. service_role only.';

revoke execute on function public.sms_send_permission_facts(uuid, text, timestamptz, jsonb, text[]) from public;
revoke execute on function public.sms_send_permission_facts(uuid, text, timestamptz, jsonb, text[]) from anon;
revoke execute on function public.sms_send_permission_facts(uuid, text, timestamptz, jsonb, text[]) from authenticated;
revoke execute on function public.sms_send_permission_facts(uuid, text, timestamptz, jsonb, text[]) from service_role;
grant execute on function public.sms_send_permission_facts(uuid, text, timestamptz, jsonb, text[]) to service_role;

-- The platform-number list, after the facts that read it are restored. Nothing else uses it.
drop table if exists public.sms_platform_numbers;
drop function if exists public.sms_platform_numbers_guard();

commit;
