-- Revert runtime first. Retain all captures and receipts for forward recovery.
begin;
set local lock_timeout = '5s';
drop function public.record_treatment_setup_group_once(uuid,uuid,text,text,smallint[],jsonb,uuid,uuid,text,uuid);
commit;
