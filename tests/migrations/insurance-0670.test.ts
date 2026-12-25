import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { normalizeSql } from "./helpers/grant-posture";
import { fileForVersion, isRepoMax } from "./helpers/migration-state";

// 0670: source contract. Behaviour is proved in tests/db/insurance-records.db.test.ts.
const read = (path: string) => normalizeSql(stripComments(readFileSync(path, "utf8")));
const UP = read(`supabase/migrations/${fileForVersion("0670")}`);
const DOWN = read("supabase/rollbacks/0670_insurance_records.down.sql");

describe("0670 insurance records", () => {
  it("is the newest migration", () => expect(isRepoMax("0670")).toBe(true));
  it("both files run in their own transaction", () => {
    for (const sql of [UP, DOWN]) {
      expect(sql.trimStart().startsWith("begin;")).toBe(true);
      expect(sql.trimEnd().endsWith("commit;")).toBe(true);
    }
  });
  it("keeps every table closed to the browser except reading, and gives no table to the server key", () => {
    expect(UP).not.toMatch(/grant (all|insert|update|delete)[^;]* to authenticated/);
    expect(UP).not.toMatch(/grant [^;]*on (table )?public\.insurance_[a-z]+ to service_role/);
    expect(UP).not.toMatch(/ to anon;/);
  });
  it("starts switched off", () => expect(UP).toMatch(/'insurance', ?'off'/));
});
