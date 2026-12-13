-- ORDER: apply this BEFORE the application change ships
-- PREPARE ONLY. Independent of photo storage and activation. JSON arguments
-- keep contact details out of request URLs. Existing identity triggers apply.
-- Outcomes: saved, invalid (input fails a shape rule, nothing written),
-- stale (record changed since read) and refused (no live session for this
-- studio and client). Invalid input is answered, never raised, including the
-- clients_preferred_name_shape rule from 0258.
begin;
set local lock_timeout = '5s';
create function public.portal_edit_profile(
  p_session uuid, p_studio uuid, p_client uuid, p_expected jsonb, p_values jsonb
) returns text language plpgsql security definer set search_path = '' as $$
declare
  v_key text;
  v_preferred text;
begin
  if jsonb_typeof(p_values) is distinct from 'object' then return 'invalid'; end if;
  foreach v_key in array array['preferred_name','pronouns','address','emergency_contact_name','emergency_contact_phone'] loop
    if not (p_values ? v_key) or jsonb_typeof(p_values -> v_key) not in ('string','null')
       or length(p_values ->> v_key) > (case v_key when 'address' then 1000 when 'pronouns' then 100
           when 'emergency_contact_phone' then 50 else 200 end) then
      return 'invalid';
    end if;
  end loop;
  v_preferred := p_values ->> 'preferred_name';
  if v_preferred is not null and (length(v_preferred) < 1 or v_preferred <> btrim(v_preferred)) then
    return 'invalid';
  end if;
  perform 1 from public.clients c where c.id = p_client and c.studio_id = p_studio
    and c.archived_at is null for update;
  if not found then return 'refused'; end if;
  perform 1 from public.client_portal_sessions s where s.id = p_session
    and s.client_id = p_client and s.studio_id = p_studio and s.revoked_at is null
    and s.expires_at > clock_timestamp() for share;
  if not found then return 'refused'; end if;
  update public.clients c set
    preferred_name = v_preferred,
    pronouns = p_values ->> 'pronouns',
    address = p_values ->> 'address',
    emergency_contact_name = p_values ->> 'emergency_contact_name',
    emergency_contact_phone = p_values ->> 'emergency_contact_phone'
  where c.id = p_client and c.studio_id = p_studio and c.archived_at is null
    and jsonb_build_object('preferred_name',c.preferred_name,'pronouns',c.pronouns,
      'address',c.address,'emergency_contact_name',c.emergency_contact_name,
      'emergency_contact_phone',c.emergency_contact_phone) = p_expected;
  return case when found then 'saved' else 'stale' end;
end;
$$;
revoke all on function public.portal_edit_profile(uuid,uuid,uuid,jsonb,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.portal_edit_profile(uuid,uuid,uuid,jsonb,jsonb) to service_role;
commit;
