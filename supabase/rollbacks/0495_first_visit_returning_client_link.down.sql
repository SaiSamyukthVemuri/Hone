-- Rollback of 0495. Linked isolated clients stay archived and their moved
-- appointments stay with the verified client; only the link record is removed.
begin;
set local lock_timeout = '5s';
drop function if exists public.link_first_visit_to_verified_client(uuid, uuid);
drop trigger if exists clients_first_visit_match on public.clients;
drop function if exists public.clients_first_visit_match();
drop index if exists public.clients_first_visit_match_idx;
alter table public.clients drop constraint if exists clients_first_visit_linked_pair;
alter table public.clients drop constraint if exists clients_first_visit_link_isolated;
alter table public.clients drop constraint if exists clients_first_visit_linked_same_studio;
alter table public.clients drop constraint if exists clients_first_visit_match_same_studio;
alter table public.clients drop column if exists first_visit_linked_at;
alter table public.clients drop column if exists first_visit_linked_client_id;
alter table public.clients drop column if exists first_visit_match_client_id;
commit;
