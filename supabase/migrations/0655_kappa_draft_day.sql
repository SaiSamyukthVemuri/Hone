-- 0655, Kappa only, never for main: the draft Terms and Privacy text of December 26, 2026 gets its own version. Main sets its day in 0596.
-- ORDER: together with the application that names the same day in lib/legal/policy-dates.ts, at the moment it goes live.
-- While only one of the two is there, a new purchase stops before Stripe is asked, with nothing charged.
-- Saved acceptances keep their version and their time. Nobody loses access and nobody is asked again.
-- Replacing the two functions keeps their owner and their grants.
begin;
set local lock_timeout = '5s';

do $$
begin
  if public.current_terms_version() is distinct from 'draft-2026-12-25'
     or public.current_privacy_version() is distinct from 'draft-2026-12-25' then
    raise exception '0655 expects the policy version draft-2026-12-25' using errcode = '23514';
  end if;
end $$;

create or replace function public.current_terms_version()
returns text language sql immutable
set search_path = pg_catalog, pg_temp
as $$ select 'draft-2026-12-26'::text $$;

create or replace function public.current_privacy_version()
returns text language sql immutable
set search_path = pg_catalog, pg_temp
as $$ select 'draft-2026-12-26'::text $$;

commit;
