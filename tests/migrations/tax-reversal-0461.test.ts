import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { BLANKET_FUNCTION_GRANT, REQUIRED_REVOKES, normalizeSql, revokedRoles } from "./helpers/grant-posture";
import { countVersion, fileForVersion, versionsAbove } from "./helpers/migration-state";

const UP = readFileSync(`supabase/migrations/${fileForVersion("0461")}`, "utf8");
const DOWN = readFileSync("supabase/rollbacks/0461_tax_reversal.down.sql", "utf8");
const M0446 = readFileSync(`supabase/migrations/${fileForVersion("0446")}`, "utf8");
const slice = (sql: string, header: string) => {
  const i = sql.indexOf(header);
  return sql.slice(i, sql.indexOf("$$;", sql.indexOf("as $$", i)) + 3);
};

describe("0461 tax reversal", () => {
  it("is one file that opens its own transaction and arms lock_timeout inside it, up and down", () => {
    expect(countVersion("0461")).toBe(1);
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
    expect(versionsAbove("0446")).toContain("0461");
    expect(versionsAbove("0461")).toContain("0477");
  });

  it("the new helper is revoked from all four roles and granted to none", () => {
    const c = stripComments(UP);
    expect(revokedRoles(c, "visit_bill_reduction_tax", "uuid,integer")).toEqual(REQUIRED_REVOKES);
    expect(c).not.toMatch(/grant execute on function public\.visit_bill_reduction_tax/);
    expect(c).not.toMatch(BLANKET_FUNCTION_GRANT);
  });

  it("fails closed without 0442 and 0446, and on any replaced body it was not written against", () => {
    const c = normalizeSql(stripComments(UP));
    expect(c).toContain("to_regclass('public.studio_taxes')is null");
    expect(c).toContain("to_regclass('public.sale_tax_lines')is null");
    for (const sig of [
      "public.payment_refund_sale_tax(uuid,uuid)", "public.payment_refunds_tax_guard()",
      "public.visit_bill_supersede(uuid,uuid,integer,text,uuid)", "public.request_payment_refund(uuid,uuid,uuid,uuid,integer,text,text,uuid)",
    ]) expect(c).toContain(`where p.oid = to_regprocedure('${sig}'))is distinct from '`);
  });

  it("removes both of 0446's refusals and keeps every other line of request_payment_refund", () => {
    const c = stripComments(UP);
    expect(c).not.toContain("tax_reduction_unsupported");
    expect(c).not.toContain("cannot be superseded until tax reversal exists");
    const before = slice(M0446, "create or replace function public.request_payment_refund(").split("\n");
    const after = slice(UP, "create or replace function public.request_payment_refund(").split("\n");
    const dropped = before.filter((l) => !after.includes(l));
    expect(dropped.filter((l) => !/tax_reduction_unsupported|v_bill\.tax_settings_id is not null|^\s*end if;$|reduced_bill_id, submission_id|v_new_bill, p_submission_id/.test(l))).toEqual([]);
  });

  it("rounds half-up in integer arithmetic on the sale's recorded figures, never a float round or the current settings", () => {
    const body = normalizeSql(stripComments(slice(UP, "create function public.visit_bill_reduction_tax(")));
    expect(body).toContain("(2 * v_reduced * s.tax_cents + s.total_cents)/(2 * s.total_cents::bigint)");
    expect(body).not.toMatch(/\bround\(|studio_sale_tax|studio_taxes|rate_milli_pct/);
  });

  it("the rollback refuses once any reversal exists and puts the 0446 bodies back", () => {
    const down = normalizeSql(stripComments(DOWN));
    expect(down).toContain("exists(select 1 from public.payment_refunds where reversed_tax_cents is not null)");
    expect(down).toContain("drop function public.visit_bill_reduction_tax(uuid,integer);");
    expect(stripComments(DOWN)).toContain(slice(M0446, "create or replace function public.request_payment_refund("));
    expect(stripComments(DOWN)).toContain(slice(M0446, "create or replace function public.visit_bill_supersede("));
  });
});
