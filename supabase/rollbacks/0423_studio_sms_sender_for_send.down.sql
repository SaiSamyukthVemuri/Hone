-- 0423 DOWN: drop the approved-sender lookup and restore 0410's sms_send_permission_facts (no stamp_explained key) and its table comment. Roll the APPLICATION back first (the send path calls it; without it no studio can send).
-- 0194's resolve_active_studio_sms_sender is untouched. IDEMPOTENT.
begin;
set local lock_timeout = '5s';

drop function if exists public.resolve_approved_studio_sms_sender(uuid);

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

comment on table public.sms_keyword_events is
  'Platform-owned, append-only ledger of inbound STOP and START, keyed (sender E.164, client phone E.164). sender NULL = a STOP whose sender is unknown (legacy backfill or an unusable To). Written only by record_sms_keyword, read only by sms_send_permission_facts (service_role). Survives client erasure and studio closure by design.';

commit;
