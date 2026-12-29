-- ORDER: apply this BEFORE the application change ships
-- Require 0716. Retain the binding after storage loss or a worker crash.
begin;
set local lock_timeout = '5s';

create table action_replay_internal.photo_uploads (
  studio_id uuid not null references public.studios(id) on delete cascade,
  image_id uuid not null,
  payload_digest bytea not null,
  primary key (studio_id, image_id)
);
alter table action_replay_internal.photo_uploads enable row level security;
revoke all on table action_replay_internal.photo_uploads from public, anon, authenticated, service_role;

-- Security: only the server stamps a fingerprint after checking the route,
-- identifying the practitioner and sanitizing the image. No image is stored here.
create function public.reserve_treatment_image_upload(
  p_studio uuid, p_actor uuid, p_image uuid, p_client uuid,
  p_session uuid, p_block uuid, p_digest text
) returns jsonb language plpgsql volatile security definer
set search_path = pg_catalog, pg_temp
set lock_timeout = '5s'
as $$
declare
  image public.treatment_images%rowtype;
  saved bytea;
  expected bytea;
begin
  if not exists (
    select 1 from public.practitioners where id=p_actor and studio_id=p_studio and active
  ) or not exists (
    select 1 from public.clients where id=p_client and studio_id=p_studio
  ) then raise exception 'Photo unavailable' using errcode = '42501'; end if;
  if p_image is null or p_digest is null or p_digest !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid photo request' using errcode = '22023';
  end if;
  expected := extensions.digest(jsonb_build_array(
    p_studio,p_actor,p_image,p_client,p_session,p_block,p_digest
  )::text,'sha256');
  perform pg_advisory_xact_lock(hashtextextended('photo_upload:' || p_image::text,0));
  select * into image from public.treatment_images where id=p_image and studio_id=p_studio;
  select r.payload_digest into saved from action_replay_internal.photo_uploads r
    where r.studio_id=p_studio and r.image_id=p_image;
  if saved is not null and saved <> expected then
    raise exception 'Photo request already used' using errcode = 'HN409';
  end if;
  -- Older metadata predates fingerprinting. Never attest a retry file as
  -- the original if the original object is no longer available to check.
  if saved is null and image.id is null then
    insert into action_replay_internal.photo_uploads values (p_studio,p_image,expected);
    saved := expected;
  end if;
  return jsonb_build_object('bound', saved is not null, 'existing',
    case when image.id is null then null else jsonb_build_object(
      'client_id', image.client_id, 'session_id', image.session_id, 'session_block_id', image.session_block_id,
      'uploaded_by', image.uploaded_by, 'storage_path', image.storage_path, 'deleted_at', image.deleted_at,
      'capture_stage', image.capture_stage
    ) end);
end;
$$;
revoke all on function public.reserve_treatment_image_upload(uuid,uuid,uuid,uuid,uuid,uuid,text)
  from public, anon, authenticated;
grant execute on function public.reserve_treatment_image_upload(uuid,uuid,uuid,uuid,uuid,uuid,text)
  to service_role;
commit;
