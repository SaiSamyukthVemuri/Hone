import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PRIVACY_VERSION_HEADER } from "@/lib/legal/policy-acceptance";
import { POLICY_PUBLISHED_ON, PRIVACY_PUBLISHED_ON } from "@/lib/legal/policy-dates";
import { stripComments } from "./helpers/function-census";
import { countVersion, fileForVersion } from "./helpers/migration-state";

// 0664: source contract. What each request saves is proved in tests/db/privacy-version-0664.db.test.ts.
const read = (path: string) => stripComments(readFileSync(path, "utf8"));
const UP = read("supabase/migrations/" + fileForVersion("0664"));
const DOWN = read("supabase/rollbacks/0664_privacy_version_of_the_texting_release.down.sql");
const all = (source: string, pattern: RegExp) => [...source.matchAll(pattern)].map((found) => found[1]);

describe("0664 gives the Privacy Policy a day of its own", () => {
  it("exists once", () => expect(countVersion("0664")).toBe(1));

  it("names the two days of the pages, in the check and in the function, and the application's header", () => {
    expect(all(UP, /v_terms_day constant text := '([^']+)'/g)).toEqual([POLICY_PUBLISHED_ON, POLICY_PUBLISHED_ON]);
    expect(all(UP, /v_texting_day constant text := '([^']+)'/g)).toEqual([PRIVACY_PUBLISHED_ON, PRIVACY_PUBLISHED_ON]);
    expect(all(UP, /->> '([^']+)'/g)).toEqual([PRIVACY_VERSION_HEADER]);
    expect(all(DOWN, /select '([^']+)'::text/g)).toEqual([POLICY_PUBLISHED_ON]);
  });

  it("changes this one function and nothing else", () => {
    for (const source of [UP, DOWN]) {
      expect(all(source, /create or replace function (public\.\w+\(\))/g)).toEqual(["public.current_privacy_version()"]);
      expect(source).not.toMatch(/\b(?:grant|revoke|alter|drop|insert|update|delete)\b/i);
    }
    expect(UP).toMatch(/returns text language plpgsql stable\s+set search_path = pg_catalog, pg_temp/);
  });
});
