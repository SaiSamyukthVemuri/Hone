-- ---------------------------------------------------------------------------
-- 0423 -- THE APPROVED SENDER A STUDIO'S TEXTS LEAVE FROM (HON-93)
-- ---------------------------------------------------------------------------
--
-- 0194's `resolve_active_studio_sms_sender` returns only the Messaging Service
-- id, and its return type cannot be widened in place. Sending needs the number
-- as well, because 0410 keys STOP and START to the number a client texted, so a
-- STOP to one studio's number must not block another's.
--
-- Product rule (Sam, 5 Dec 2026): a studio without an APPROVED sender sends NO
-- SMS. There is no fallback to Hone's own number, for appointment or waitlist
-- texts. For US texting, APPROVED means two things together:
--
--   1. the sender is `active` -- 0191's readiness CHECK proves the number was
--      bought, attached to a Messaging Service and test-sent successfully; and
--   2. the A2P campaign recorded for THAT sender (0229) is `verified`, was
--      checked for the same number and the same Messaging Service the sender
--      holds now. A binding checked for another number or service proves
--      nothing about this one.
--
-- The whole approval predicate is the WHERE clause below, in one place. Relaxing
-- it to "active only" is a one-clause change to this function.
--
-- Returns a SET, like 0194: one live row per studio is guaranteed by
-- studio_sms_senders_one_live_per_studio, and a set lets a violated invariant
-- surface as ambiguity for the caller to refuse rather than as a silently
-- chosen first row. Zero rows means "no approved sender": a configuration
-- fact, never an error. No claim key, lease, phone_number_sid or other studio.

begin;
set local lock_timeout = '5s';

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

-- sms_send_permission_facts (0410, not yet hosted when this was written, so it is replaced here, not edited there): the same function plus
-- ONE key, stamp_explained. The STOP route stamps every matching client row phone-wide with the ledger STOP's own time, whichever studio
-- number the person texted. With per-studio numbers the send check must know whether the ledger explains a stamp: an explained stamp
-- defers to the per-number ledger decision; an unexplained one (the pre-0410 deploy window, an unusable To, a STOP with no MessageSid) stands.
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
    -- HON-93 (0423): a ledger STOP for this phone carries exactly the row stamp's time (milliseconds: the STOP route stamps the event's own
    -- time, which JavaScript holds to the millisecond). Decided HERE, never on JavaScript times. FALSE when no stamp was passed or no
    -- STOP matches: an unexplained stamp then stands. A STOP with no MessageSid stamps the request time, so it is unexplained too.
    'stamp_explained', coalesce(p_row_stop_at is not null and exists (
      select 1 from public.sms_keyword_events s
       where v.phone is not null and s.phone_e164 = v.phone and s.kind = 'stop'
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
               'verified_after_row_stamp', coalesce(c.last_verified_at > p_row_stop_at, false)))
        from (
          select e.purpose::text as purpose, max(e.created_at) as last_at,
                 max(e.created_at) filter (where e.phone_verified_at is not null) as last_verified_at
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
            from public.sms_keyword_events s
           where v.phone is not null and s.phone_e164 = v.phone
           group by s.sender_e164
        ) k
    ), '[]'::jsonb)
  )
  from v;
$$;

revoke execute on function public.sms_send_permission_facts(uuid, text, timestamptz) from public;
revoke execute on function public.sms_send_permission_facts(uuid, text, timestamptz) from anon;
revoke execute on function public.sms_send_permission_facts(uuid, text, timestamptz) from authenticated;
revoke execute on function public.sms_send_permission_facts(uuid, text, timestamptz) from service_role;
grant execute on function public.sms_send_permission_facts(uuid, text, timestamptz) to service_role;

comment on table public.sms_keyword_events is
  'Platform-owned, append-only ledger of inbound STOP and START, keyed (sender E.164, client phone E.164). From 0423 the sender is a studio''s own number, so a row can identify the studio a person stopped; it is personal data. sender NULL = a STOP whose sender is unknown (legacy backfill or an unusable To) and blocks every number. Written only by record_sms_keyword, read only by sms_send_permission_facts (service_role). Survives client erasure and studio closure by design.';

commit;
