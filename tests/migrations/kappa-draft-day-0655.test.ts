import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { POLICY_PUBLISHED_ON } from "@/lib/legal/policy-dates";
import { stripComments } from "./helpers/function-census";
import { fileForVersion } from "./helpers/migration-state";

const read = (path: string) => stripComments(readFileSync(path, "utf8"));
const UP = read(`supabase/migrations/${fileForVersion("0655")}`);
const DOWN = read("supabase/rollbacks/0655_kappa_draft_day.down.sql");
const days = (sql: string) => ({
  expects: [...sql.matchAll(/is distinct from '([^']+)'/g)].map((m) => m[1]),
  saves: [...sql.matchAll(/select '([^']+)'::text/g)].map((m) => m[1]),
});

describe("0655 the draft day of the Kappa test site", () => {
  it("saves the version the pages show, for both texts, and the way back returns to the one before", () => {
    const up = days(UP);
    expect(up.saves).toEqual([POLICY_PUBLISHED_ON, POLICY_PUBLISHED_ON]);
    expect(up.expects).toHaveLength(2);
    expect(days(DOWN)).toEqual({ expects: up.saves, saves: up.expects });
  });

  it("changes no saved row, table, constraint or grant", () => {
    for (const sql of [UP, DOWN]) {
      expect(sql).not.toMatch(/\b(update|delete|insert|alter|drop|grant|revoke|create table)\b/i);
      expect(sql.trim()).toMatch(/^begin;\s*set local lock_timeout = '5s';[\s\S]*commit;$/);
    }
  });
});
