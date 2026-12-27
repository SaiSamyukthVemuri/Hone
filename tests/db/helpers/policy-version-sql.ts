// The two functions as 0596 writes them, for any day. No database here, so the unit test of 0596 can compare the text.
import { readFileSync } from "node:fs";
import { fileForVersion } from "../../migrations/helpers/migration-state";

// The version the database names before 0596.
export const EARLIER = "2026-05-22";
export const NAMES = ["current_terms_version", "current_privacy_version"] as const;

export const policyVersionSql = (day: string): string[] =>
  NAMES.map((name) => `create or replace function public.${name}()
returns text language sql immutable
set search_path = pg_catalog, pg_temp
as $$ select '${day}'::text $$;`);

/** The functions the release ships, from their own files: the Terms from 0596, Privacy with its header rule from 0664. */
export const releasedPolicySql = (): string[] =>
  [["0596", NAMES[0]], ["0664", NAMES[1]]].map(([version, name]) => {
    const source = readFileSync("supabase/migrations/" + fileForVersion(version), "utf8");
    const found = source.split("create or replace function public." + name + "()")[1]?.split("$$;")[0];
    if (!found) throw new Error(version + " does not write " + name);
    return "create or replace function public." + name + "()" + found + "$$;";
  });
