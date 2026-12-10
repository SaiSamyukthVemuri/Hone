import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { BLANKET_FUNCTION_GRANT, REQUIRED_REVOKES, grantedRoles, normalizeSql, revokedRoles } from "./helpers/grant-posture";
import { countVersion, fileForVersion, isRepoMax } from "./helpers/migration-state";

const UP = readFileSync(`supabase/migrations/${fileForVersion("0450")}`, "utf8");
const DOWN = readFileSync("supabase/rollbacks/0450_settlement_undo_for_card.down.sql", "utf8");
const SQL = normalizeSql(stripComments(UP));

describe("0450 settlement undo for a card charge (HON-215)", () => {
  it("is the repository max and one file", () => {
    expect(countVersion("0450")).toBe(1);
    expect(isRepoMax("0450")).toBe(true);
  });

  it("opens its own transaction and arms lock_timeout inside it, up and down", () => {
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout"));
    }
  });

  it("grants the undo command to authenticated only, after revoking it from all four roles", () => {
    const c = stripComments(UP);
    expect(c).not.toMatch(BLANKET_FUNCTION_GRANT);
    expect(revokedRoles(c, "undo_appointment_settlement_for_card", "uuid,uuid,text,boolean")).toEqual(REQUIRED_REVOKES);
    expect(grantedRoles(c, "undo_appointment_settlement_for_card", "uuid,uuid,text,boolean")).toEqual(["authenticated"]);
  });

  it("revokes the retirement guard trigger function from all four roles and grants it to none", () => {
    const c = stripComments(UP);
    expect(revokedRoles(c, "appointment_settlements_retirement_guard", "")).toEqual(REQUIRED_REVOKES);
    expect(grantedRoles(c, "appointment_settlements_retirement_guard", "")).toEqual([]);
  });

  it("keeps the closed method vocabulary: no card and no hone value", () => {
    expect(SQL).not.toMatch(/appointment_settlements_method_check/);
    expect(SQL).not.toMatch(/'card'|'hone'/);
  });

  it("never deletes and never writes a charge attempt", () => {
    expect(SQL).not.toMatch(/\bdelete\s+from\b/);
    expect(SQL).not.toMatch(/update public\.payment_charge_attempts/);
    expect(SQL).not.toMatch(/retire_ready_card_attempts/);
  });

  it("takes the shared appointment key before the row lock", () => {
    const body = SQL.slice(SQL.indexOf("create function public.undo_appointment_settlement_for_card"));
    const lock = body.indexOf("pg_advisory_xact_lock(public.appointment_settlement_lock_key(");
    const row = body.indexOf("for update");
    expect(lock).toBeGreaterThan(-1);
    expect(row).toBeGreaterThan(lock);
  });
});
