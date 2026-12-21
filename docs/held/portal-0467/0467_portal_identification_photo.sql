-- ORDER: apply this BEFORE the application change ships
-- HELD. Requires 0375, approved wording, private bucket, tested queue drain
-- and separate application/studio activation. Never reuse clinical images.
begin;
set local lock_timeout = '5s';
-- A client upload has no practitioner creator. Bind it to a portal grant.
alter table public.client_id_photos alter column created_by drop not null;
create function public.portal_identification_photo(
  p_session uuid, p_studio uuid, p_client uuid, p_operation text,
  p_version text default null, p_hash text default null,
  p_path text default null, p_bytes integer default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_wording public.client_id_photo_wording_versions%rowtype;
  v_last public.client_id_photo_consents%rowtype;
  v_existing text;
  v_path text;
  v_consent uuid;
  v_enabled boolean;
begin
  perform 1 from public.clients c where c.id = p_client and c.studio_id = p_studio
    and c.archived_at is null for update;
  if not found then return null; end if;
  perform 1 from public.client_portal_sessions s where s.id = p_session
    and s.client_id = p_client and s.studio_id = p_studio and s.revoked_at is null
    and s.expires_at > clock_timestamp() for share;
  if not found then return null; end if;
  select * into v_last from public.client_id_photo_consents where studio_id = p_studio
    and client_id = p_client order by seq desc limit 1;
  select storage_path into v_existing from public.client_id_photos where studio_id = p_studio and client_id = p_client;
  if p_operation = 'withdraw' then
    delete from public.client_id_photos where client_id = p_client and studio_id = p_studio;
    if found then
      insert into public.client_id_photo_audit(studio_id,client_id,event) values (p_studio,p_client,'photo_removed');
    end if;
    update public.client_id_photo_pending_object_deletions set reservation = false, reserved_client_id = null
      where studio_id = p_studio and reserved_client_id = p_client and reservation;
    if v_last.event = 'granted' then
      insert into public.client_id_photo_consents(studio_id,client_id,event,wording_version,wording_sha256,provided_by,channel)
        values (p_studio,p_client,'withdrawn',v_last.wording_version,v_last.wording_sha256,'client','client_form');
      insert into public.client_id_photo_audit(studio_id,client_id,event) values (p_studio,p_client,'consent_withdrawn');
    end if;
    return jsonb_build_object('ok',true);
  end if;
  select * into v_wording from public.client_id_photo_wording_versions where approved_at is not null
    order by approved_at desc, created_at desc limit 1;
  select enabled into v_enabled from public.studio_client_id_photo_settings where studio_id = p_studio for share;
  if v_enabled is not true or v_wording.version is null then
    if p_operation = 'read' and v_last.event = 'granted' then return jsonb_build_object('withdraw',true); end if;
    return null;
  end if;
  if p_operation = 'read' then
    return jsonb_build_object('version',v_wording.version,'wording',v_wording.wording,'hash',v_wording.wording_sha256,
      'withdraw',coalesce(v_last.event = 'granted',false),
      'path',case when v_last.event = 'granted' then v_existing end);
  end if;
  if p_version is distinct from v_wording.version or p_hash is distinct from v_wording.wording_sha256 then return null; end if;
  if p_operation = 'reserve' then
    if (select count(*) from public.client_id_photo_pending_object_deletions where
      reserved_client_id = p_client and reservation and delete_after > now()) >= 5 then return null; end if;
    v_path := p_studio::text || '/' || p_client::text || '/' || gen_random_uuid()::text || '.webp';
    insert into public.client_id_photo_pending_object_deletions(studio_id,storage_path,delete_after,reservation,reserved_client_id)
      values (p_studio,v_path,clock_timestamp()+interval '15 minutes',true,p_client);
    return jsonb_build_object('path',v_path);
  end if;
  if p_operation is distinct from 'commit' or p_bytes is null or p_bytes not between 1 and 524288 then return null; end if;
  delete from public.client_id_photo_pending_object_deletions where studio_id = p_studio and reserved_client_id = p_client
    and reservation and storage_path = p_path and delete_after > clock_timestamp();
  if not found then return null; end if;
  insert into public.client_id_photo_consents(studio_id,client_id,event,wording_version,wording_sha256,provided_by,channel)
    values (p_studio,p_client,'granted',p_version,p_hash,'client','client_form') returning id into v_consent;
  insert into public.client_id_photo_audit(studio_id,client_id,event) values (p_studio,p_client,'consent_granted');
  insert into public.client_id_photos(client_id,studio_id,storage_path,byte_size,width,height,consent_id,created_by)
    values (p_client,p_studio,p_path,p_bytes,384,384,v_consent,null)
    on conflict (client_id) do update set storage_path = excluded.storage_path, byte_size = excluded.byte_size,
      width = 384, height = 384, consent_id = v_consent, created_by = null, updated_at = now();
  insert into public.client_id_photo_audit(studio_id,client_id,event)
    values (p_studio,p_client,case when v_existing is null then 'photo_set' else 'photo_replaced' end);
  return jsonb_build_object('ok',true);
end;
$$;
revoke all on function public.portal_identification_photo(uuid,uuid,uuid,text,text,text,text,integer) from public, anon, authenticated, service_role;
grant execute on function public.portal_identification_photo(uuid,uuid,uuid,text,text,text,text,integer) to service_role;
commit;
