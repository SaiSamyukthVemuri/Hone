import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { BLANKET_FUNCTION_GRANT, REQUIRED_REVOKES, grantedRoles, normalizeSql, revokedRoles } from "./helpers/grant-posture";
import { countVersion, fileForVersion, versionsAbove } from "./helpers/migration-state";

const UP = readFileSync(`supabase/migrations/${fileForVersion("0460")}`, "utf8");
const DOWN = readFileSync("supabase/rollbacks/0460_card_payment_tax.down.sql", "utf8");

const FUNCTIONS: Array<[string, string]> = [
  ["appointment_sale_tax_rate", "uuid,uuid"],
  ["create_taxed_session_charge_attempt", "uuid,uuid,uuid,uuid,uuid,integer,text,uuid,uuid,text,text,text,boolean,text"],
];

describe("0460 card payment tax", () => {
  it("is one file that opens its own transaction and arms lock_timeout inside it, up and down", () => {
    expect(countVersion("0460")).toBe(1);
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout"));
    }
  });

  it("orders the tax migration after its prerequisites and before the charge claim", () => {
    expect(countVersion("0442")).toBe(1);
    expect(countVersion("0446")).toBe(1);
    expect(versionsAbove("0442")).toContain("0446");
    expect(versionsAbove("0446")).toContain("0460");
    expect(versionsAbove("0460")).toContain("0477");
  });

  it.each(FUNCTIONS)("%s is revoked from all four roles by name and granted to service_role only", (fn, args) => {
    const c = stripComments(UP);
    expect(revokedRoles(c, fn, args)).toEqual(REQUIRED_REVOKES);
    expect(grantedRoles(c, fn, args)).toEqual(["service_role"]);
  });

  it("grants no blanket function execute", () => {
    expect(stripComments(UP)).not.toMatch(BLANKET_FUNCTION_GRANT);
  });

  it("refuses to apply before 0446", () => {
    const c = normalizeSql(stripComments(UP));
    expect(c).toContain("to_regprocedure('public.studio_sale_tax(uuid,uuid,integer)')is null");
  });

  it("computes the tax with studio_sale_tax only, never its own arithmetic", () => {
    const c = normalizeSql(stripComments(UP));
    expect(c).toContain("from public.studio_sale_tax(p_studio_id,p_appointment_id,p_subtotal_cents)");
    expect(c).not.toMatch(/100000|\bround\(/);
  });

  it("writes only session payments, never a split or fee attempt", () => {
    const c = normalizeSql(stripComments(UP));
    expect(c).toContain("'session_payment'");
    expect(c).not.toMatch(/'split_payment'|'late_cancellation_fee'|'no_show_fee'/);
  });

  it("the rollback drops exactly the two functions", () => {
    const down = normalizeSql(stripComments(DOWN));
    expect(down.match(/drop function/g)).toHaveLength(2);
    expect(down).toContain("drop function public.appointment_sale_tax_rate(uuid,uuid);");
    expect(down).toContain(`drop function public.create_taxed_session_charge_attempt(${FUNCTIONS[1][1]});`);
  });
});
