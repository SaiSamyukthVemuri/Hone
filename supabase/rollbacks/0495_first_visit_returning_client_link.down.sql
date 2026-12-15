-- Rollback of 0495. Linked isolated clients stay archived and their moved
-- appointments stay with the verified client. The link command, the match
-- trigger and the match column go. When any client was already linked, the
-- link provenance (first_visit_linked_client_id, first_visit_linked_at, their
-- same-studio FK and pair check) is kept so the studio can still see which
-- archived record moved to which client; otherwise it is dropped too.
begin;
set local lock_timeout = '5s';
drop function if exists public.link_first_visit_to_verified_client(uuid, uuid);
drop trigger if exists clients_first_visit_match on public.clients;
drop function if exists public.clients_first_visit_match();
drop index if exists public.clients_first_visit_match_idx;
alter table public.clients drop constraint if exists clients_first_visit_link_isolated;
alter table public.clients drop constraint if exists clients_first_visit_match_same_studio;
alter table public.clients drop column if exists first_visit_match_client_id;

do $$
begin
  if not exists (select 1 from public.clients where first_visit_linked_client_id is not null) then
    alter table public.clients drop constraint if exists clients_first_visit_linked_pair;
    alter table public.clients drop constraint if exists clients_first_visit_linked_same_studio;
    alter table public.clients drop column if exists first_visit_linked_at;
    alter table public.clients drop column if exists first_visit_linked_client_id;
  end if;
end;
$$;
commit;
