-- ORDER: apply this BEFORE the application change ships
-- HON-299: the client and appointment delivery notices read failures scoped to that client before any limit.
-- 0236's owner_delivery_incidents bounds the whole studio to 200 retained appointments first, so a client's open
-- failure could drop out of it. Same evidence rule as 0236 (latest retained attempt per incident and appointment);
-- 0236 itself is unchanged.
begin;
set local lock_timeout = '5s';

create function public.owner_client_delivery_failures(
  p_studio_id uuid,
  p_client_id uuid,
  p_appointment_id uuid default null
)
returns table (appointment_id uuid, channel text, last_reason text, claimed_at timestamptz)
language plpgsql stable security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  if auth.uid() is null or p_studio_id is null or p_client_id is null
     or not public.is_studio_owner(p_studio_id) then
    raise exception 'not the owner of this studio' using errcode = '42501';
  end if;
  return query
  with open_incidents as (
    select d.channel, d.purpose, d.failure_class
    from public.delivery_incidents d
    where d.studio_id = p_studio_id and d.resolved_at is null
  ), client_appointments as (
    select a.id from public.appointments a
    where a.studio_id = p_studio_id and a.client_id = p_client_id
      and (p_appointment_id is null or a.id = p_appointment_id)
  ), attempts as (
    select 'email'::text as channel, d.purpose, d.failure_class, m.id as message_id, m.appointment_id, m.claimed_at,
           coalesce(m.provider_reason, m.bounce_type, m.provider_error) as reason
    from open_incidents d
    join public.email_outbound_messages m on m.studio_id = p_studio_id
      and m.purpose = d.purpose and m.status = d.failure_class
    join client_appointments a on a.id = m.appointment_id
    where d.channel = 'email'
    union all
    select 'sms'::text, d.purpose, d.failure_class, m.id, m.appointment_id, m.claimed_at,
           case when m.provider_error_code is not null then 'twilio_' || m.provider_error_code::text end
    from open_incidents d
    join public.sms_outbound_messages m on m.studio_id = p_studio_id
      and m.purpose = d.purpose and m.status = d.failure_class
    join client_appointments a on a.id = m.appointment_id
    where d.channel = 'sms'
  ), latest as (
    -- One row per open incident (channel, purpose, failure class) and appointment, as 0236.
    select distinct on (t.appointment_id, t.channel, t.purpose, t.failure_class) t.*
    from attempts t
    order by t.appointment_id, t.channel, t.purpose, t.failure_class, t.claimed_at desc, t.message_id desc
  )
  select l.appointment_id, l.channel, l.reason, l.claimed_at
  from latest l
  order by l.claimed_at desc, l.appointment_id, l.channel
  limit 200;
end;
$$;

revoke all on function public.owner_client_delivery_failures(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.owner_client_delivery_failures(uuid, uuid, uuid) to authenticated;

commit;
