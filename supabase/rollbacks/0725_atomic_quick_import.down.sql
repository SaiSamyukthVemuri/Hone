-- Roll back the application first. Retain the completed imports and their audit history.
begin;
set local lock_timeout = '5s';
drop function public.commit_quick_import_once(uuid,uuid,uuid,text,text,integer,integer,jsonb,jsonb);
alter table public.import_batches drop column quick_import_receipt;
commit;
