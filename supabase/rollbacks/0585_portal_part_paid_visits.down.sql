-- Reverses 0585. It stores nothing, so nothing is lost. Deploy the application without the portal's part-paid section first.
begin;
set local lock_timeout = '5s';
drop function if exists public.list_client_part_paid_visits(uuid, uuid);
commit;
