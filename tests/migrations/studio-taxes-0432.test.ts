import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { BLANKET_FUNCTION_GRANT, REQUIRED_REVOKES, grantedRoles, normalizeSql, revokedRoles } from "./helpers/grant-posture";
import { countVersion, fileForVersion } from "./helpers/migration-state";

const UP = readFileSync(`supabase/migrations/${fileForVersion("0432")}`, "utf8");
const DOWN = readFileSync("supabase/rollbacks/0432_studio_taxes.down.sql", "utf8");

const COMMANDS: Array<[string, string, string[]]> = [
  ["set_studio_tax_settings", "uuid,integer,text,date,text", ["authenticated"]],
  ["set_studio_tax_service", "uuid,uuid,boolean", ["authenticated"]],
  ["set_studio_tax_collection", "uuid,integer,boolean", ["authenticated"]],
  ["record_studio_tax_rules", "uuid,integer,text,boolean,boolean,text,date,text,uuid,text", ["service_role"]],
  ["studio_tax_active", "uuid", ["authenticated", "service_role"]],
  ["studio_tax_current", "uuid", []],
  ["payment_refund_sale_tax", "uuid,uuid", []],
  ["studio_tax_settings_guard", "", []],
  ["sale_tax_columns_guard", "", []],
  ["payment_refunds_tax_guard", "", []],
];

describe("0432 studio taxes", () => {
  it("is one file that opens its own transaction and arms lock_timeout inside it, up and down", () => {
    expect(countVersion("0432")).toBe(1);
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout"));
    }
  });

  it.each(COMMANDS)("revokes %s from all four roles by name and grants only what it needs", (fn, args, roles) => {
    const c = stripComments(UP);
    expect(revokedRoles(c, fn, args)).toEqual(REQUIRED_REVOKES);
    expect(grantedRoles(c, fn, args)).toEqual(roles);
  });

  it("grants no blanket function execute and no write on the new tables", () => {
    const c = normalizeSql(stripComments(UP));
    expect(stripComments(UP)).not.toMatch(BLANKET_FUNCTION_GRANT);
    for (const t of ["studio_tax_settings", "studio_tax_services"]) {
      expect(c).toContain(`revoke all on public.${t} from public,anon,authenticated,service_role;`);
    }
    expect(c).not.toMatch(/grant (insert|update|delete)[^;]*studio_tax_/);
  });

  it("makes collection impossible without the recorded accountant rules and the owner's settings", () => {
    const c = normalizeSql(stripComments(UP));
    expect(c).toContain("or(collection = 'on' and collection_confirmed_by_practitioner_id is not null and collection_confirmed_at is not null");
    expect(c).toContain("and tax_point is not null)");
    expect(c).toMatch(/rules_confirmed_by is not null\s*and rules_confirmed_on is not null and rules_reference is not null/);
  });

  it("names no constraint after a column's own inline check, so a fresh chain applies", () => {
    const c = normalizeSql(stripComments(UP));
    const named = [...c.matchAll(/constraint ([a-z_]+) check/g)].map((m) => m[1]);
    expect(new Set(named).size).toBe(named.length);
    expect(named).not.toContain("studio_tax_settings_collection_check");
    expect(named).toContain("studio_tax_settings_collection_state_check");
  });

  it.each([["visit_bills", "total_cents"], ["payment_charge_attempts", "amount_cents"], ["appointment_settlements", "amount_cents"]])(
    "a taxed %s row must carry both amounts, never NULL", (table, total) => {
      const c = normalizeSql(stripComments(UP));
      const i = c.indexOf(`add constraint ${table}_tax_check check(`);
      expect(i).toBeGreaterThan(-1);
      const body = c.slice(i, c.indexOf(";", i));
      expect(body).toContain(`subtotal_cents is not null and tax_cents is not null and subtotal_cents >= 0 and tax_cents >= 0 and subtotal_cents + tax_cents = ${total}`);
    });

  it("keeps the rollout key list and adds studio_taxes in off and pilot modes only", () => {
    const c = normalizeSql(stripComments(UP));
    expect(c).toContain("check(key in('charting_new_view_xcell','front_desk','split_payments','studio_taxes'))");
    expect(c).toContain("check(key <> 'studio_taxes' or mode in('off','pilot'))");
    expect(normalizeSql(stripComments(DOWN))).toContain("check(key in('charting_new_view_xcell','front_desk','split_payments'))");
  });

  it("the rollback refuses once any tax has been recorded", () => {
    const c = normalizeSql(stripComments(DOWN));
    for (const t of ["visit_bills", "payment_charge_attempts", "appointment_settlements"]) {
      expect(c).toContain(`exists(select 1 from public.${t} where tax_settings_id is not null)`);
    }
    expect(c).toContain("exists(select 1 from public.payment_refunds where reversed_tax_cents is not null)");
    expect(c).toContain("exists(select 1 from public.studio_tax_settings where collection = 'on')");
  });
});
