-- Rollback for 0551: drops the client-scoped read. The application falls back to 0236's studio projection.
begin;
set local lock_timeout = '5s';
drop function if exists public.owner_client_delivery_failures(uuid, uuid, uuid);
commit;
