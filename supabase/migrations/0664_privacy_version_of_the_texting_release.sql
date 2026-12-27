-- ORDER: apply this BEFORE the application change ships
-- 0664 HON-93: the Privacy Policy and the SMS Terms get a day of their own when texting is released. The Terms keep theirs.
--
-- WHY A HEADER. Between this file and the new application, the site still shows the Privacy Policy of the Terms release. So a save says
-- which text was on the page: the new application sends x-hone-privacy-version with its own day, and the older one sends nothing.
--   no header, or the day of the Terms release -> that day, as before this file
--   the day of the texting release             -> that day
--   anything else                              -> refused, and nothing is saved
-- The header can only choose between two published days. Only the service role may call the functions below, and none takes a day
-- as an argument, so a browser with a normal login cannot reach them with or without the header.
--
-- STABLE, NOT IMMUTABLE. The answer now depends on the request, so the function may no longer be marked immutable. Owner, grants and
-- search_path stay. Everything that uses current_privacy_version(), read from the catalog in tests/db/privacy-version-0664.db.test.ts:
--   functions, all volatile: hone_stamp_signup_consent, admin_accept_pending_invitation(uuid, uuid), accept_studio_offer,
--                            record_hone_checkout_consents
--   indexes, column defaults, check constraints, generated columns, views, policies: none
-- Saved acceptances are not touched. Nobody is asked again and nobody loses access.
--
-- The days are POLICY_PUBLISHED_ON and PRIVACY_PUBLISHED_ON in lib/legal/policy-dates.ts; scripts/set-policy-publish-day.mjs --privacy sets
-- them here. A draft day is refused as soon as the Terms are published. Needs 0596.
-- Rollback: take the application back first, then supabase/rollbacks/0664_privacy_version_of_the_texting_release.down.sql.
begin;
set local lock_timeout = '5s';

do $$
declare
  v_terms_day constant text := '2026-12-27';
  v_texting_day constant text := '2026-12-28';
begin
  if public.current_terms_version() is distinct from v_terms_day or public.current_privacy_version() is distinct from v_terms_day then
    raise exception '0664 expects 0596 with the policy version %', v_terms_day using errcode = 'check_violation';
  end if;
  if (v_texting_day like 'draft-%') is distinct from (v_terms_day like 'draft-%') then
    raise exception '0664: one of the two days is a draft' using errcode = 'check_violation';
  end if;
  if v_texting_day <= v_terms_day then
    raise exception '0664: the texting release must have a later day than the Terms' using errcode = 'check_violation';
  end if;
end;
$$;

create or replace function public.current_privacy_version()
returns text language plpgsql stable
set search_path = pg_catalog, pg_temp
as $$
declare
  v_terms_day constant text := '2026-12-27';
  v_texting_day constant text := '2026-12-28';
  v_shown text := nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-hone-privacy-version';
begin
  if v_shown is null or v_shown = v_terms_day then return v_terms_day; end if;
  if v_shown = v_texting_day then return v_texting_day; end if;
  raise exception 'this Privacy Policy version is not published' using errcode = 'check_violation';
end;
$$;

commit;
