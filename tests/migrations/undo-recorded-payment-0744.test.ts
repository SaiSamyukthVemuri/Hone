import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { BLANKET_FUNCTION_GRANT, REQUIRED_REVOKES, grantedRoles, normalizeSql, revokedRoles } from "./helpers/grant-posture";
import { countVersion, fileForVersion, isRepoMax } from "./helpers/migration-state";

const UP = readFileSync(`supabase/migrations/${fileForVersion("0744")}`, "utf8");
const DOWN = readFileSync("supabase/rollbacks/0744_undo_recorded_payment.down.sql", "utf8");
const CODE = stripComments(UP);
const SQL = normalizeSql(CODE);

describe("0744 undo a recorded payment", () => {
  it("is the newest migration, in one transaction with a lock timeout, up and down", () => {
    expect(countVersion("0744")).toBe(1);
    expect(isRepoMax("0744")).toBe(true);
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout"));
    }
  });

  it("states that it is applied before the application change", () => {
    expect(UP.split("\n")[0]).toBe("-- ORDER: apply this BEFORE the application change ships");
  });

  it("lets only a signed-in user call the command, and nobody call the guard", () => {
    expect(CODE).not.toMatch(BLANKET_FUNCTION_GRANT);
    expect(revokedRoles(CODE, "undo_recorded_payment", "uuid,uuid,text,boolean")).toEqual(REQUIRED_REVOKES);
    expect(grantedRoles(CODE, "undo_recorded_payment", "uuid,uuid,text,boolean")).toEqual(["authenticated"]);
    expect(revokedRoles(CODE, "appointment_settlements_retirement_guard", "")).toEqual(REQUIRED_REVOKES);
    expect(grantedRoles(CODE, "appointment_settlements_retirement_guard", "")).toEqual([]);
  });

  it("never deletes and never writes a charge attempt", () => {
    expect(SQL).not.toMatch(/\bdelete\s+from\b/);
    expect(SQL).not.toMatch(/(update|insert into) public\.(payment_charge_attempts|payment_refunds|sale_tax_lines)/);
  });
});
