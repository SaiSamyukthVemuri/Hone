-- Way back of 0655, Kappa only. Together with the application that names the draft of December 25, 2026.
-- Acceptances saved in between keep the version of December 26, which is the text those people saw.
begin;
set local lock_timeout = '5s';

do $$
begin
  if public.current_terms_version() is distinct from 'draft-2026-12-26'
     or public.current_privacy_version() is distinct from 'draft-2026-12-26' then
    raise exception '0655 expects the policy version draft-2026-12-26' using errcode = '23514';
  end if;
end $$;

create or replace function public.current_terms_version()
returns text language sql immutable
set search_path = pg_catalog, pg_temp
as $$ select 'draft-2026-12-25'::text $$;

create or replace function public.current_privacy_version()
returns text language sql immutable
set search_path = pg_catalog, pg_temp
as $$ select 'draft-2026-12-25'::text $$;

commit;
