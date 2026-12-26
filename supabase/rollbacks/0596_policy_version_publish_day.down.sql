-- Undo of 0596: new acceptances name the version 2026-05-22 again. Acceptances saved in the meantime keep their version.
begin;
set local lock_timeout = '5s';

create or replace function public.current_terms_version()
returns text language sql immutable
set search_path = pg_catalog, pg_temp
as $$ select '2026-05-22'::text $$;

create or replace function public.current_privacy_version()
returns text language sql immutable
set search_path = pg_catalog, pg_temp
as $$ select '2026-05-22'::text $$;

commit;
