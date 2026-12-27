-- ORDER: apply this BEFORE the application change ships. Applied only with the owner's approval of its release (HON-129).
-- Links a standalone chart to one appointment of the same client, so the chart's visit can be checked out.
-- A chart is linked once and never relinked, and only to a visit with no live chart. It takes start_session's
-- coalesce lock (0241) first, so a chart start for the same client, practitioner and modality cannot link the
-- same visit at the same time. A start by another practitioner or modality is not serialized: see the design note.
begin;
set local lock_timeout = '5s';

create or replace function public.link_chart_to_appointment(
  p_studio_id      uuid,
  p_session_id     uuid,
  p_appointment_id uuid
)
returns text
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_session_client uuid;
  v_session_appt   uuid;
  v_session_pract  uuid;
  v_session_mod    text;
  v_session_status text;
  v_appt_client    uuid;
  v_appt_pract     uuid;
  v_appt_status    text;
begin
  if p_studio_id is null or p_session_id is null or p_appointment_id is null then
    return 'not_found';
  end if;

  perform 1 from public.practitioners p
   where p.studio_id = p_studio_id and p.user_id = auth.uid() and p.active and p.role = 'owner';
  if not found then
    return 'not_owner';
  end if;

  -- Non-locking read of the lock dimensions. Advisory locks first, rows second: start_session's coalesce key,
  -- then the visit's settlement key, as the settlement and charge commands take it.
  select s.client_id, s.practitioner_id, s.modality
    into v_session_client, v_session_pract, v_session_mod
    from public.sessions s
   where s.id = p_session_id and s.studio_id = p_studio_id and s.deleted_at is null;
  if not found then
    return 'not_found';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    p_studio_id::text || ':' || v_session_client::text || ':' || v_session_pract::text || ':' || v_session_mod, 0));
  perform pg_advisory_xact_lock(public.appointment_settlement_lock_key(p_appointment_id));

  select s.client_id, s.appointment_id, s.record_status
    into v_session_client, v_session_appt, v_session_status
    from public.sessions s
   where s.id = p_session_id and s.studio_id = p_studio_id and s.deleted_at is null
   for update;
  if not found then
    return 'not_found';
  end if;
  if v_session_appt is not null then
    return case when v_session_appt = p_appointment_id then 'already_linked' else 'linked_elsewhere' end;
  end if;
  if v_session_status <> 'draft' then
    return 'chart_finalized';
  end if;

  select a.client_id, a.practitioner_id, a.status
    into v_appt_client, v_appt_pract, v_appt_status
    from public.appointments a
   where a.id = p_appointment_id and a.studio_id = p_studio_id
   for update;
  if not found then
    return 'not_found';
  end if;
  if v_appt_client is distinct from v_session_client then
    return 'different_client';
  end if;
  if v_appt_pract is not null and v_appt_pract <> v_session_pract then
    return 'different_practitioner';
  end if;
  if v_appt_status not in ('confirmed', 'completed') then
    return 'not_checkout_eligible';
  end if;

  if exists (
    select 1 from public.sessions s
     where s.studio_id = p_studio_id and s.appointment_id = p_appointment_id and s.deleted_at is null
  ) then
    return 'appointment_has_chart';
  end if;

  if exists (
    select 1 from public.payment_charge_attempts a
     where a.studio_id = p_studio_id and a.session_id = p_session_id
  ) then
    return 'chart_has_card_attempt';
  end if;

  update public.sessions s
     set appointment_id = p_appointment_id
   where s.id = p_session_id and s.studio_id = p_studio_id and s.appointment_id is null;

  return 'linked';
end;
$$;

revoke execute on function public.link_chart_to_appointment(uuid, uuid, uuid) from public;
revoke execute on function public.link_chart_to_appointment(uuid, uuid, uuid) from anon;
revoke execute on function public.link_chart_to_appointment(uuid, uuid, uuid) from service_role;
grant execute on function public.link_chart_to_appointment(uuid, uuid, uuid) to authenticated;

commit;
