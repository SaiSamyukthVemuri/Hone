-- 0596: the Terms and Privacy version saved with each new acceptance becomes the publish date of the two pages.
-- ORDER: app-independent (only the database uses what it changes; no app code reads or writes it, now or later)
-- When: right after the two pages with this publish date are live, and before the first purchase.
-- "draft-<day>" is a text nobody has published: never apply 0596 to production while it says draft. scripts/set-policy-publish-day.mjs sets the day.
-- The date is POLICY_PUBLISHED_ON in lib/legal/policy-dates.ts; tests/migrations/policy-version-0596.test.ts compares them.
-- Saved acceptances are not touched: each keeps its version and its time. Nobody loses access. 0596 asks nobody to
-- accept again; joining another studio has needed its own acceptance since 0447.
-- Replacing the two functions keeps their owner and their grants.
begin;
set local lock_timeout = '5s';

do $$
begin
  if public.current_terms_version() is distinct from '2026-05-22'
     or public.current_privacy_version() is distinct from '2026-05-22' then
    raise exception '0596 expects the policy version 2026-05-22' using errcode = '23514';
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
