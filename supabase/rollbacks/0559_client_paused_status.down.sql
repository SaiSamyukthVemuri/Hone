-- Rollback for 0559: removes the Paused status columns. Paused clients become Active; nothing else changes.
begin;
set local lock_timeout = '5s';

alter table public.clients
  drop constraint if exists clients_paused_by_needs_paused_at,
  drop constraint if exists clients_paused_by_same_studio_fk;

alter table public.clients
  drop column if exists paused_by,
  drop column if exists paused_at;

commit;
