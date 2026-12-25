import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { normalizeSql } from "./helpers/grant-posture";
import { fileForVersion, isRepoMax } from "./helpers/migration-state";

// 0672: source contract. Behaviour is proved in tests/db/insurance-open-claims.db.test.ts.
const read = (path: string) => normalizeSql(stripComments(readFileSync(path, "utf8")));
const UP = read(`supabase/migrations/${fileForVersion("0672")}`);
const DOWN = read("supabase/rollbacks/0672_insurance_open_claims.down.sql");

describe("0672 insurance open claims", () => {
  it("both files run in their own transaction and change no table or stored row", () => {
    for (const sql of [UP, DOWN]) {
      expect(sql.trimStart().startsWith("begin;")).toBe(true);
      expect(sql.trimEnd().endsWith("commit;")).toBe(true);
      expect(sql).not.toMatch(/\b(create|alter|drop) table\b|\binsert into\b|\bupdate public\.|\bdelete from\b/);
    }
  });
  it("gives nobody a new command and nobody but the owner a new row to read", () => {
    expect(UP).not.toMatch(/\bgrant\b/);
    expect(UP).toMatch(/revoke execute on function public\.insurance_claim_holds\(uuid,\s*uuid\)\s*from public,\s*anon,\s*authenticated,\s*service_role;/);
    expect(UP.match(/alter policy/g)).toHaveLength(3);
  });
  it("is the newest migration", () => expect(isRepoMax("0672")).toBe(true));
});
