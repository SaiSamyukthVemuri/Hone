// The two functions as 0596 writes them, for any day. No database here, so the unit test of 0596 can compare the text.

// The version the database names before 0596.
export const EARLIER = "2026-05-22";
export const NAMES = ["current_terms_version", "current_privacy_version"] as const;

export const policyVersionSql = (day: string): string[] =>
  NAMES.map((name) => `create or replace function public.${name}()
returns text language sql immutable
set search_path = pg_catalog, pg_temp
as $$ select '${day}'::text $$;`);
