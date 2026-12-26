import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { POLICY_PUBLISHED_ON } from "@/lib/legal/policy-dates";
import { EARLIER, policyVersionSql } from "../db/helpers/policy-version-sql";
import { stripComments } from "./helpers/function-census";
import { countVersion, fileForVersion } from "./helpers/migration-state";

// 0596: source contract. Saved and new acceptances are proved in tests/db/policy-version-0596.db.test.ts.
const read = (path: string) => stripComments(readFileSync(path, "utf8"));
const UP = read("supabase/migrations/" + fileForVersion("0596"));
const DOWN = read("supabase/rollbacks/0596_policy_version_publish_day.down.sql");
const BEFORE = read("supabase/migrations/" + fileForVersion("0141"));
const versions = (source: string) =>
  Object.fromEntries([...source.matchAll(/function public\.(current_(?:terms|privacy)_version)\(\)[\s\S]*?select '([^']+)'::text/g)].map((m) => [m[1], m[2]]));

describe("0596 moves the policy version saved with new acceptances", () => {
  it("exists once", () => expect(countVersion("0596")).toBe(1));

  it("both versions are the publish date shown on the pages, so the two places cannot drift apart", () => {
    expect(versions(UP)).toEqual({ current_terms_version: POLICY_PUBLISHED_ON, current_privacy_version: POLICY_PUBLISHED_ON });
  });

  it("the purchase tests put the same state on the test database, and start from the same earlier version", () => {
    const statements = UP.match(/create or replace function[\s\S]*?\$\$;/g);
    expect(statements).toEqual(policyVersionSql(POLICY_PUBLISHED_ON));
    expect(versions(DOWN)).toEqual({ current_terms_version: EARLIER, current_privacy_version: EARLIER });
  });

  it("changes no saved acceptance and no grant, in either direction", () => {
    for (const source of [UP, DOWN]) expect(source).not.toMatch(/\b(update|insert|delete|alter|grant|revoke|drop)\b/i);
  });

  it("the undo restores the version from 0141", () => expect(versions(DOWN)).toEqual(versions(BEFORE)));
});
