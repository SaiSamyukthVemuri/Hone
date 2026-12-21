-- Stop uploads first. Refuse rollback while active client-created rows remain.
begin;
alter table public.client_id_photos alter column created_by set not null;
drop function public.portal_identification_photo(uuid,uuid,uuid,text,text,text,text,integer);
commit;
