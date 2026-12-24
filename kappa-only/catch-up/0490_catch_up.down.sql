-- KAPPA ONLY. Never add this file to a branch that goes to main, and never run it in production.
-- Puts the 0490 functions back to the version of b80b5a422.
-- Run it together with the app build that goes back. No photo detail is lost.
begin;
set local lock_timeout = '5s';

do $check$
declare v_bad text;
begin
  select string_agg(w.fn, ', ') into v_bad
    from (values
      ('public.set_treatment_image_details(uuid,uuid,text,text,text,text,date,text,jsonb)', '4d90a58ce89082b1aecef2f479a4d437'),
      ('public.create_treatment_image_with_details(uuid,uuid,uuid,uuid,text,text,text,text,bigint,text,text,text,text,date,text)', 'cdf4ff4e7dc71b1e82edd5c044015701')) w(fn, body_md5)
    left join pg_catalog.pg_proc p on p.oid = pg_catalog.to_regprocedure(w.fn)
   where p.oid is null or pg_catalog.md5(p.prosrc) is distinct from w.body_md5;
  if v_bad is not null then
    raise exception '0490 way back: expected the caught-up 0490, not found for: %', v_bad using errcode = '23514';
  end if;
end;
$check$;

drop function public.set_treatment_image_details(uuid,uuid,text,text,text,text,date,text,jsonb);

create function public.set_treatment_image_details(
  p_image_id uuid, p_client_id uuid, p_title text, p_note text, p_area text,
  p_side text, p_taken_on date, p_kind text
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_studio uuid;
  v_record_status text;
  v_id uuid;
begin
  select t.studio_id, s.record_status into v_studio, v_record_status
    from public.treatment_images t
    left join public.sessions s on s.id = t.session_id and s.studio_id = t.studio_id and s.client_id = t.client_id
   where t.id = p_image_id and t.client_id = p_client_id and t.deleted_at is null
     and exists (select 1 from public.treatment_image_actor(t.studio_id))
   for update of t;
  if not found then
    return null;
  end if;
  if length(nullif(btrim(p_note), '')) > 1000 then
    raise exception 'Note is too long.' using errcode = 'check_violation';
  end if;
  if p_kind is not null and p_kind not in ('before', 'after', 'other') then
    raise exception 'Invalid photo type.' using errcode = 'check_violation';
  end if;

  -- The archived chart remains read-only. Only the gallery may store an annotation for its photo.
  if v_record_status in ('finalized', 'void') then
    insert into public.treatment_photo_gallery_details (
      image_id, photo_title, gallery_note, photo_area, photo_side, photo_taken_on, gallery_stage
    ) values (
      p_image_id, nullif(btrim(p_title), ''), nullif(btrim(p_note), ''),
      nullif(btrim(p_area), ''), p_side, p_taken_on, p_kind
    ) on conflict (image_id) do update
      set photo_title = excluded.photo_title,
          gallery_note = excluded.gallery_note,
          photo_area = excluded.photo_area,
          photo_side = excluded.photo_side,
          photo_taken_on = excluded.photo_taken_on,
          gallery_stage = excluded.gallery_stage;
    return p_image_id;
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

create or replace function public.create_treatment_image_with_details(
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
grant execute on function public.set_treatment_image_details(uuid,uuid,text,text,text,text,date,text) to authenticated;

commit;
