-- ORDER: apply this BEFORE the application change ships
begin;
set local lock_timeout = '5s';

alter table public.treatment_images
  add column photo_title text check (length(photo_title) between 1 and 120),
  add column photo_area text check (length(photo_area) between 1 and 80),
  add column photo_side text check (photo_side in ('left', 'right', 'bilateral', 'center', 'n/a')),
  add column photo_taken_on date,
  add column gallery_stage text check (gallery_stage in ('before', 'after', 'other'));

create table public.treatment_photo_gallery_details (
  image_id uuid primary key references public.treatment_images(id) on delete cascade,
  photo_title text check (length(photo_title) between 1 and 120),
  gallery_note text check (length(gallery_note) between 1 and 1000),
  photo_area text check (length(photo_area) between 1 and 80),
  photo_side text check (photo_side in ('left', 'right', 'bilateral', 'center', 'n/a')),
  photo_taken_on date,
  gallery_stage text check (gallery_stage in ('before', 'after', 'other'))
);

alter table public.treatment_photo_gallery_details enable row level security;
revoke all on public.treatment_photo_gallery_details from public, anon, authenticated, service_role;
grant select on public.treatment_photo_gallery_details to authenticated;
create policy "Practitioners read their studio photo annotations"
  on public.treatment_photo_gallery_details for select to authenticated
  using (exists (
    select 1 from public.treatment_images t
     where t.id = treatment_photo_gallery_details.image_id and t.deleted_at is null
       and public.is_studio_member(t.studio_id)
  ));

create function public.set_treatment_image_details(
  p_image_id uuid, p_client_id uuid, p_title text, p_note text, p_area text,
  p_side text, p_taken_on date, p_kind text, p_expected jsonb
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_studio uuid;
  v_record_status text;
  v_current jsonb;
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

  -- p_expected is what the editor started from (null only for a new photo). The photo row is locked above, so a
  -- mismatch means someone else saved first: refuse with HN409, the stale-save code 0547 uses, and write nothing.
  if p_expected is not null then
    select case
        when v_record_status in ('finalized', 'void') and d.image_id is not null then jsonb_build_object(
          'title', d.photo_title, 'note', d.gallery_note, 'area', d.photo_area,
          'side', d.photo_side, 'taken_on', d.photo_taken_on, 'kind', d.gallery_stage)
        when v_record_status in ('finalized', 'void') then jsonb_build_object(
          'title', null, 'note', null, 'area', null,
          'side', null, 'taken_on', null, 'kind', coalesce(t.capture_stage, t.gallery_stage))
        else jsonb_build_object(
          'title', t.photo_title, 'note', nullif(t.practitioner_note, ''), 'area', t.photo_area,
          'side', t.photo_side, 'taken_on', t.photo_taken_on, 'kind', coalesce(t.capture_stage, t.gallery_stage))
      end into v_current
      from public.treatment_images t
      left join public.treatment_photo_gallery_details d on d.image_id = t.id
     where t.id = p_image_id;
    if v_current is distinct from p_expected then
      raise exception 'changed_elsewhere: the photo details were changed by someone else' using errcode = 'HN409';
    end if;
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
  if public.set_treatment_image_details(v_id, p_client_id, p_title, p_note, p_area, p_side, p_taken_on, p_kind, null) is null then
    raise exception 'Could not save the image.' using errcode = 'check_violation';
  end if;
  return v_id;
end;
$$;

revoke all on function public.set_treatment_image_details(uuid,uuid,text,text,text,text,date,text,jsonb)
  from public, anon, authenticated, service_role;
revoke all on function public.create_treatment_image_with_details(uuid,uuid,uuid,uuid,text,text,text,text,bigint,text,text,text,text,date,text)
  from public, anon, authenticated, service_role;
grant execute on function public.set_treatment_image_details(uuid,uuid,text,text,text,text,date,text,jsonb) to authenticated;
grant execute on function public.create_treatment_image_with_details(uuid,uuid,uuid,uuid,text,text,text,text,bigint,text,text,text,text,date,text) to authenticated;

-- A visit label change supersedes Other in the same authorized write.
do $migration$
declare
  authority regprocedure := pg_catalog.to_regprocedure('public.set_treatment_image_capture_stage(uuid,uuid,text)');
  predecessor text;
  definition text;
begin
  select p.prosrc, pg_catalog.pg_get_functiondef(p.oid) into predecessor, definition
  from pg_catalog.pg_proc p where p.oid = authority and p.prosecdef;
  if pg_catalog.md5(predecessor) is distinct from 'c020cdcbbe2d4431f6b8694e52057516' then
    raise exception '0490: expected 0232 photo label authority' using errcode = '23514';
  end if;
  execute replace(definition, '     set capture_stage = p_stage',
    E'     set capture_stage = p_stage,\n         gallery_stage = case when t.session_id is null then t.gallery_stage end');
end;
$migration$;

commit;
