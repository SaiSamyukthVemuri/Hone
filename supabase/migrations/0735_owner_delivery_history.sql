-- ORDER: apply this BEFORE the application change ships
-- Read only. Retained attempts from 0206/0210 and 0212/0221, including 0734 if installed.
-- No message content, appointment, waitlist, client or provider identifiers are returned.
begin;
set local lock_timeout = '5s';

create function public.owner_delivery_history(
  p_studio_id uuid, p_attention boolean, p_before timestamptz, p_tie text
) returns table (
  channel text, purpose text, status text, reason text, attempted_at text, tie text
) language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
declare
  -- Same Toronto privacy publication cutoff as the owner notices. No historical reconstruction.
  since_at constant timestamptz := greatest(now() - interval '336 hours', timestamptz '2026-12-30 05:00:00+00');
begin
  if auth.uid() is null or p_studio_id is null or public.is_studio_owner(p_studio_id) is not true then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_attention is null or (p_before is null) <> (p_tie is null)
     or not isfinite(p_before) or p_tie !~ '^[es][a-f0-9]{64}$' then
    raise exception 'invalid history cursor' using errcode = '22023';
  end if;

  -- Each indexed studio/time scan takes at most one page plus a lookahead. Both cursors
  -- use the original microseconds and an opaque tie-breaker, independent of status changes.
  return query
    with attempts as (
      (select 'sms' as medium, m.purpose as kind, m.status as outcome,
          case
            when m.status='skipped' then case
              when m.skip_reason='quiet_hours' then 'time'
              when m.skip_reason in ('opted_out','no_consent','mobile_unverified') then 'permission'
              when m.skip_reason in ('invalid_phone','destination_blocked') then 'destination'
              else 'held' end
            when m.status in ('refused','undelivered','failed') and m.provider_error_code=30034 then 'carrier'
            when m.status in ('refused','undelivered','failed') and m.provider_error_code=21614 then 'destination'
            else null end as detail,
          m.created_at as stamp, k.marker
        from public.sms_outbound_messages m
        cross join lateral (select 's' || encode(sha256(uuid_send(m.studio_id)||uuid_send(m.id)), 'hex') as marker) k
       where m.studio_id=p_studio_id and m.created_at between since_at and now()
         and m.purpose in ('appointment_confirmation','appointment_reminder_24h','appointment_reminder_2h',
                           'appointment_cancellation','appointment_reschedule','waitlist_join_acknowledgement','waitlist_invitation')
         and (not p_attention or m.status in ('refused','undelivered','failed','unknown'))
         and (p_before is null or (m.created_at,k.marker collate "C") < (p_before,p_tie collate "C"))
       order by m.created_at desc,k.marker collate "C" desc limit 21)
      union all
      (select 'email', m.purpose, m.status, case when m.status='skipped' then 'held' end,
          m.created_at, k.marker
        from public.email_outbound_messages m
        cross join lateral (select 'e' || encode(sha256(uuid_send(m.studio_id)||uuid_send(m.id)), 'hex') as marker) k
       where m.studio_id=p_studio_id and m.created_at between since_at and now()
         and m.purpose in ('appointment_confirmation','appointment_reminder_24h','appointment_reminder_2h',
                           'appointment_cancellation','appointment_reschedule','waitlist_join_acknowledgement','waitlist_invitation')
         and (not p_attention or m.status in ('refused','failed','unknown','bounced','suppressed','delivery_delayed'))
         and (p_before is null or (m.created_at,k.marker collate "C") < (p_before,p_tie collate "C"))
       order by m.created_at desc,k.marker collate "C" desc limit 21)
    )
    select a.medium,a.kind,a.outcome,a.detail,
           to_char(a.stamp at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),a.marker
      from attempts a order by a.stamp desc,a.marker collate "C" desc limit 21;
end $$;
revoke all on function public.owner_delivery_history(uuid,boolean,timestamptz,text)
  from public, anon, authenticated, service_role;
grant execute on function public.owner_delivery_history(uuid,boolean,timestamptz,text) to authenticated;
commit;
