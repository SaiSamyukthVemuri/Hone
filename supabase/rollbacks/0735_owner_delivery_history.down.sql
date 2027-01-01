-- Remove the application reader first. Both ledgers and all evidence remain intact.
begin;
set local lock_timeout = '5s';
drop function public.owner_delivery_history(uuid,boolean,timestamptz,text) restrict;
commit;
