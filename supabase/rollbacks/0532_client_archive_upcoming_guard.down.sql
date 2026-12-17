-- Roll back both 0532 triggers together. Existing appointments and archives stay intact.
begin;
set local lock_timeout = '5s';

drop trigger if exists upcoming_visit_requires_active_client on public.appointments;
drop trigger if exists client_archive_requires_resolved_visits on public.clients;
drop function if exists public.guard_upcoming_visit_client_archive();
drop function if exists public.guard_client_archive_upcoming_visits();

commit;
