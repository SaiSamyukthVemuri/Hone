import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { BLANKET_FUNCTION_GRANT, REQUIRED_REVOKES, grantedRoles, normalizeSql, revokedRoles } from "./helpers/grant-posture";
import { countVersion, fileForVersion } from "./helpers/migration-state";

const UP = readFileSync(`supabase/migrations/${fileForVersion("0446")}`, "utf8");
const DOWN = readFileSync("supabase/rollbacks/0446_sale_tax.down.sql", "utf8");

const FUNCTIONS: Array<[string, string, string[]]> = [
  ["studio_sale_tax", "uuid,uuid,integer", []],
  ["studio_sale_tax_from_collected", "uuid,uuid,integer", []],
  ["sale_tax_lines_guard", "", []],
  ["ensure_visit_bill", "uuid,uuid,integer,text,boolean", ["authenticated"]],
  ["record_appointment_settlement", "uuid,uuid,text,integer,text,boolean", ["authenticated"]],
  ["record_adjusted_appointment_settlement", "uuid,uuid,text,integer,text,boolean,integer,integer,text", ["authenticated"]],
  ["supersede_appointment_settlement", "uuid,uuid,text,integer,text,text,boolean", ["authenticated"]],
  ["preserve_settlement_fee_adjustment", "", []],
  ["withdraw_studio_tax", "uuid,uuid", ["authenticated"]],
  ["initialize_studio_payment_jurisdiction_from_history", "uuid,text,text,text,text,text,boolean,text[],uuid[]", ["service_role"]],
  ["initialize_studio_payment_jurisdiction_from_history_v2", "uuid,text,text,text,text,text,boolean,text[],uuid[],uuid[],text", ["service_role"]],
];

describe("0446 sale tax", () => {
  it("is one file that opens its own transaction and arms lock_timeout inside it, up and down", () => {
    expect(countVersion("0446")).toBe(1);
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout"));
    }
  });

  it.each(FUNCTIONS)("revokes %s from all four roles by name and grants only what it needs", (fn, args, roles) => {
    const c = stripComments(UP);
    expect(revokedRoles(c, fn, args)).toEqual(REQUIRED_REVOKES);
    expect(grantedRoles(c, fn, args)).toEqual(roles);
  });

  it("grants no blanket function execute and no write on sale_tax_lines", () => {
    const c = normalizeSql(stripComments(UP));
    expect(stripComments(UP)).not.toMatch(BLANKET_FUNCTION_GRANT);
    expect(c).toContain("revoke all on public.sale_tax_lines from public,anon,authenticated,service_role;");
    expect(c).toContain("grant select on public.sale_tax_lines to authenticated,service_role;");
    expect(c).not.toMatch(/grant (insert|update|delete)[^;]*sale_tax_lines/);
  });

  it("rounds half-up in integer arithmetic, never with a float round", () => {
    const c = normalizeSql(stripComments(UP));
    expect(stripComments(UP)).toMatch(/\(\(p_subtotal_cents::bigint \* v_rate \+ 50000\) \/ 100000\)::integer/);
    expect(c).not.toMatch(/\bround\(/);
  });

  it("takes the tax date from the visit in the studio's timezone, never from now or current_date", () => {
    const c = normalizeSql(stripComments(UP));
    const i = c.indexOf("create function public.studio_sale_tax(");
    const body = c.slice(i, c.indexOf("$$;", i));
    expect(body).toContain("(a.starts_at at time zone st.timezone)::date");
    expect(body).not.toMatch(/current_date|now\(\)/);
  });

  it("the rollback refuses once any tax line or taxed sale exists", () => {
    const down = normalizeSql(stripComments(DOWN));
    expect(down).toContain("exists(select 1 from public.sale_tax_lines)");
    expect(down).toContain("drop table public.sale_tax_lines;");
    expect(down).toContain("drop function public.studio_sale_tax(uuid,uuid,integer);");
    expect(down).toContain("drop function public.studio_sale_tax_from_collected(uuid,uuid,integer);");
  });
});

describe("0446 rollback preserves the pre-tax catalog fingerprint", () => {
  // PostgreSQL fingerprints prosrc including comments and whitespace.
  function body(sql: string, name: string) {
    const start = sql.indexOf(`function public.${name}(`);
    expect(start).toBeGreaterThanOrEqual(0);
    const open = sql.indexOf("as $$", start);
    const close = sql.indexOf("$$;", open + 5);
    expect(open).toBeGreaterThan(start);
    expect(close).toBeGreaterThan(open + 5);
    return sql.slice(open + 5, close);
  }
  it.each([
    ["ensure_visit_bill", "0394"],
    ["record_appointment_settlement", "0254"],
    ["record_adjusted_appointment_settlement", "0381"],
    ["supersede_appointment_settlement", "0187"],
    ["preserve_settlement_fee_adjustment", "0381"],
  ])("restores the original body of %s from %s", (name, version) => {
    const before = readFileSync(`supabase/migrations/${fileForVersion(version)}`, "utf8");
    expect(body(DOWN, name)).toBe(body(before, name));
  });
});
