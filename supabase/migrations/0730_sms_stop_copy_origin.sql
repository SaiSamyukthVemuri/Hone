-- 0730: HON-219. Distinguish carried and independent STOPs during the shared-number hold.
-- ORDER: apply this BEFORE the application change ships
-- After 0426, 0427, 0428, 0449, 0458 and 0650. Only the service can read the extra evidence.
-- Older applications ignore the additional fields. No ledger or consent rows change.
begin;
set local lock_timeout = '5s';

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
    -- Only a phone-wide permission read needs to check missed webhooks on other accounts.
    -- A claim or uncertain delivery alone is a hold. Never disclose a phone to an unrelated account.
    'shared_stop_accounts', case when p_studio_id is null and p_row_stop_at is null and v.phone is not null then (
      with inbound as (
        select s.account_sid, s.studio_id, count(*) over (partition by e.seq) as matches
          from ev e
          join public.studio_sms_senders s on s.phone_number = e.sender_e164
           and e.occurred_at >= coalesce(s.provisioned_at, s.created_at)
           and (s.released_at is null or e.occurred_at <= s.released_at)
         where e.source in ('twilio_inbound', 'provider_21610')
      ), contacts as (
        select s.account_sid, s.studio_id,
               m.provider_message_sid is not null as reached,
               m.status in ('claimed', 'unknown') as uncertain
          from public.studio_sms_senders s
          join public.sms_send_destinations d
            on d.studio_id = s.studio_id and d.destination_digest = public.sms_destination_digest(v.phone)
           and d.sender_key in (s.phone_number, s.messaging_service_sid)
           and d.noted_at >= coalesce(s.provisioned_at, s.created_at) and (s.released_at is null or d.noted_at <= s.released_at)
          join public.sms_outbound_messages m on m.id = d.message_id and m.studio_id = s.studio_id
         where s.account_owner = 'hone' and m.status not in ('skipped', 'refused')
        union all
        select i.account_sid, i.studio_id, i.matches = 1, i.matches <> 1
          from inbound i
         where i.account_sid is not null
        union all
        select s.account_sid, s.studio_id, true, false
          from public.studio_sms_senders s
          join public.waitlist_sms_reconsent_events e on e.studio_id = s.studio_id and e.sender_e164 = s.phone_number
                   and e.choice = 'texts' and e.verification_method = 'sms_otp'
                   and e.verified_at >= coalesce(s.provisioned_at, s.created_at) and (s.released_at is null or e.verified_at <= s.released_at)
          join h on h.h_key_id = e.hash_key_id and h.h_hash = e.phone_hash
         where s.account_owner = 'hone'
      ), linked as (
        select c.account_sid, bool_and(a.account_sid is not null) and bool_or(c.reached) as verified
          from contacts c
          left join public.studio_twilio_accounts a on a.studio_id = c.studio_id and a.account_sid = c.account_sid
         where c.reached or c.uncertain
         group by c.account_sid
         limit 9
      )
      select case when count(*) > 8 or bool_or(not linked.verified)
                    or exists (select 1 from public.waitlist_sms_reconsent_events w
                                where w.choice = 'texts' and (p_key_ids is null or w.hash_key_id <> all (p_key_ids)))
                  then null
                  else coalesce(jsonb_agg(linked.account_sid order by linked.account_sid), '[]'::jsonb) end
        from linked
    ) end,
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
               -- An independent STOP remains in force even when a newer copy has the same timestamp.
               -- Only a unique original platform number for every standing copy can permit a shared restart.
               'standing_stops_copied_from', case when k.stop_seq is not null and (k.start_seq is null or k.start_seq < k.stop_seq) then (
                 select case when bool_and(s.source = 'carried_from_shared' and origin.matches = 1)
                                   and min(origin.sender) = max(origin.sender) then min(origin.sender) end
                   from ev s
                   cross join lateral (
                     select count(distinct original.sender_e164) as matches, min(original.sender_e164) as sender
                       from ev original
                       join public.sms_platform_numbers platform on platform.phone_e164 = original.sender_e164
                      where original.kind = 'stop' and original.source <> 'carried_from_shared'
                        and original.occurred_at = s.occurred_at and original.seq < s.seq
                        and original.sender_e164 <> s.sender_e164
                   ) origin
                  where s.sender_e164 = k.sender_e164 and s.kind = 'stop'
                    and (k.start_seq is null or s.seq > k.start_seq)
               ) end,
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
