begin;
set local lock_timeout = '5s';
drop index if exists public.client_intake_forms_one_open_per_client;
commit;
