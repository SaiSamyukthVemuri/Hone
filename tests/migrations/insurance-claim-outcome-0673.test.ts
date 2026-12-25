import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { normalizeSql } from "./helpers/grant-posture";
import { fileForVersion, isRepoMax } from "./helpers/migration-state";

// 0673: source contract. Behaviour is proved in tests/db/insurance-claim-outcome.db.test.ts.
const read = (path: string) => normalizeSql(stripComments(readFileSync(path, "utf8")));
const UP = read(`supabase/migrations/${fileForVersion("0673")}`);
const DOWN = read("supabase/rollbacks/0673_insurance_claim_keeps_visit_finished.down.sql");

describe("0673 a claim stands only on a finished visit", () => {
  it("both files run in their own transaction and change no table or stored row", () => {
    for (const sql of [UP, DOWN]) {
      expect(sql.trimStart().startsWith("begin;")).toBe(true);
      expect(sql.trimEnd().endsWith("commit;")).toBe(true);
      expect(sql).not.toMatch(/\b(create|alter|drop) table\b|\binsert into\b|\bupdate public\.|\bdelete from\b/);
    }
  });
  it("gives nobody a new command", () => {
    expect(UP).not.toMatch(/\bgrant\b/);
    expect(UP).toMatch(/revoke execute on function public\.insurance_claim_visit_finished\(\)\s*from public,\s*anon,\s*authenticated,\s*service_role;/);
  });
  it("is the newest migration", () => expect(isRepoMax("0673")).toBe(true));
});
