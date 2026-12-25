import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { normalizeSql } from "./helpers/grant-posture";
import { fileForVersion, isRepoMax } from "./helpers/migration-state";

// 0671: source contract. Behaviour is proved in tests/db/insurance-claims.db.test.ts.
const read = (path: string) => normalizeSql(stripComments(readFileSync(path, "utf8")));
const UP = read(`supabase/migrations/${fileForVersion("0671")}`);
const DOWN = read("supabase/rollbacks/0671_insurance_claims.down.sql");

describe("0671 insurance claims", () => {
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
  it("is the newest migration", () => expect(isRepoMax("0671")).toBe(true));
  it("adds no second record of money received: an insurer payment and its return use the visit's own rows", () => {
    expect(UP).toMatch(/insert into public\.visit_external_payments/);
    expect(UP).toMatch(/insert into public\.payment_refunds/);
    expect(UP).not.toMatch(/payment_charge_attempts \(|platform_fee/);
  });
});
