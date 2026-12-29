-- Roll the app back first. Leave every active, released and consumed hold intact.
begin;
set local lock_timeout = '5s';
drop function public.hold_portal_slot_once(uuid,uuid,uuid,timestamptz,uuid);
alter table public.public_booking_holds drop column request_id;
commit;
