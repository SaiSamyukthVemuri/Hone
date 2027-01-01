-- 0664 way back. Take the application that uses it back first: it refuses every acceptance while the database cannot save its day.
-- New acceptances name the day of the Terms release again. Acceptances saved in the meantime keep their version.
begin;
set local lock_timeout = '5s';

create or replace function public.current_privacy_version()
returns text language sql immutable
set search_path = pg_catalog, pg_temp
as $$ select '2026-12-27'::text $$;

commit;
