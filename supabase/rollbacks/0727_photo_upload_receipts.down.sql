-- Revert runtime first. Metadata and stored objects survive. Keep a backup
-- of the fingerprints before removing protection for historical retries.
begin;
set local lock_timeout = '5s';
drop function public.reserve_treatment_image_upload(uuid,uuid,uuid,uuid,uuid,uuid,text);
drop table action_replay_internal.photo_uploads;
commit;
