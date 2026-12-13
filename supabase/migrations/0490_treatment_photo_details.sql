-- ORDER: apply this BEFORE the application change ships
begin;
set local lock_timeout = '5s';

alter table public.treatment_images
  add column photo_title text check (length(photo_title) between 1 and 120),
  add column photo_area text check (length(photo_area) between 1 and 80),
  add column photo_side text check (photo_side in ('left', 'right', 'bilateral', 'center', 'n/a')),
  add column photo_taken_on date,
  add column gallery_stage text check (gallery_stage in ('before', 'after', 'other'));

create function public.set_treatment_image_details(
  p_image_id uuid, p_client_id uuid, p_title text, p_note text, p_area text,
  p_side text, p_taken_on date, p_kind text
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_studio uuid;
  v_id uuid;
begin
  select t.studio_id into v_studio
    from public.treatment_images t
   where t.id = p_image_id and t.client_id = p_client_id and t.deleted_at is null;
  if v_studio is null or not exists (select 1 from public.treatment_image_actor(v_studio)) then
    return null;
  end if;
  if length(nullif(btrim(p_note), '')) > 1000 then
    raise exception 'Note is too long.' using errcode = 'check_violation';
  end if;
  if p_kind is not null and p_kind not in ('before', 'after', 'other') then
    raise exception 'Invalid photo type.' using errcode = 'check_violation';
  end if;

  update public.treatment_images t
     set photo_title = nullif(btrim(p_title), ''),
         practitioner_note = nullif(btrim(p_note), ''),
         photo_area = nullif(btrim(p_area), ''),
         photo_side = p_side,
         photo_taken_on = p_taken_on,
         gallery_stage = case when t.session_id is null or p_kind = 'other' then p_kind end,
         capture_stage = case when t.session_id is not null and p_kind in ('before', 'after') then p_kind end
   where t.id = p_image_id and t.client_id = p_client_id and t.studio_id = v_studio and t.deleted_at is null
     and (t.session_id is null or exists (
       select 1 from public.sessions s where s.id = t.session_id and s.studio_id = t.studio_id
         and s.client_id = t.client_id and s.record_status is distinct from 'finalized' and s.record_status is distinct from 'void'
     ))
   returning t.id into v_id;
  return v_id;
end;
$$;

create function public.create_treatment_image_with_details(
  p_id uuid, p_client_id uuid, p_session_id uuid, p_session_block_id uuid,
  p_storage_bucket text, p_storage_path text, p_original_filename text, p_content_type text, p_size_bytes bigint,
  p_title text, p_note text, p_area text, p_side text, p_taken_on date, p_kind text
) returns uuid
language plpgsql security invoker set search_path = ''
as $$
declare
  v_id uuid;
begin
  v_id := public.create_treatment_image_metadata(p_id, p_client_id, p_session_id, p_session_block_id,
    p_storage_bucket, p_storage_path, p_original_filename, p_content_type, p_size_bytes);
  if public.set_treatment_image_details(v_id, p_client_id, p_title, p_note, p_area, p_side, p_taken_on, p_kind) is null then
    raise exception 'Could not save the image.' using errcode = 'check_violation';
  end if;
  return v_id;
end;
$$;

revoke all on function public.set_treatment_image_details(uuid,uuid,text,text,text,text,date,text)
  from public, anon, authenticated, service_role;
revoke all on function public.create_treatment_image_with_details(uuid,uuid,uuid,uuid,text,text,text,text,bigint,text,text,text,text,date,text)
  from public, anon, authenticated, service_role;
grant execute on function public.set_treatment_image_details(uuid,uuid,text,text,text,text,date,text) to authenticated;
grant execute on function public.create_treatment_image_with_details(uuid,uuid,uuid,uuid,text,text,text,text,bigint,text,text,text,text,date,text) to authenticated;

commit;
