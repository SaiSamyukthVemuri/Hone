import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isRepoMax } from "./helpers/migration-state";

const PREV = readFileSync("supabase/migrations/0446_sale_tax.sql", "utf8");
const UP = readFileSync("supabase/migrations/0523_adjustment_reason_meaningful.sql", "utf8");
const DOWN = readFileSync("supabase/rollbacks/0523_adjustment_reason_meaningful.down.sql", "utf8");
const md5 = (s: string) => createHash("md5").update(s).digest("hex");
const fn = (sql: string, name: string) => {
  const start = sql.indexOf(`create or replace function public.${name}(`);
  const end = sql.indexOf("\n$$;\n", start) + 5;
  expect(start).toBeGreaterThan(-1);
  return sql.slice(start, end);
};
const prosrc = (f: string) => f.slice(f.indexOf("$$") + 2, f.lastIndexOf("$$"));
const NAMES = ["ensure_visit_bill", "record_adjusted_appointment_settlement"] as const;

describe("0523 is shaped like a sealed migration", () => {
  it("is the repository maximum while nothing sits above it", () => {
    expect(isRepoMax("0523")).toBe(true);
  });
  it("opens its own transaction and arms lock_timeout inside it, both ways", () => {
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;\nset local lock_timeout = '5s';$/m);
      expect(f.trimEnd().endsWith("commit;")).toBe(true);
    }
  });
  it("carries an ORDER header", () => {
    expect(UP).toMatch(/^-- ORDER: apply this BEFORE the application change ships$/m);
  });
  it("adds two nullable columns and no constraint, and writes no rows", () => {
    const outside = UP.replace(/\bas \$\$[\s\S]*?\n\$\$;\n/g, "\n");
    expect(outside).not.toMatch(/add constraint|^\s*(insert|update|delete)\b/im);
    const alter = outside.slice(outside.indexOf("alter table"), outside.indexOf(";", outside.indexOf("alter table")));
    expect(alter).not.toMatch(/not null|default|constraint/i);
    expect(outside.match(/^alter table .*$/gm)).toEqual(["alter table public.payment_charge_attempts"]);
    expect(outside).toContain("  add column reference_amount_cents integer,\n  add column adjustment_reason text;");
  });
  it("records the deploy-skew window and the 0543 follow-up", () => {
    expect(UP).toContain("DEPLOY-SKEW WINDOW");
    expect(UP).toContain("0543 (held, separate approval)");
  });
});

describe("0523 up: each command is its 0446 body plus one helper condition", () => {
  it.each(NAMES)("%s differs from 0446 only by the helper call", (name) => {
    const prev = fn(PREV, name);
    const next = fn(UP, name);
    const call = name === "ensure_visit_bill"
      ? "not public.adjustment_reason_is_meaningful(v_reason) or "
      : "not public.adjustment_reason_is_meaningful(reason) or ";
    expect(next.split(call)).toHaveLength(2);
    expect(next.replace(call, "")).toBe(prev);
  });
  it.each(NAMES)("guards %s on the 0446 md5 before the replace and on its own md5 after", (name) => {
    const before = UP.indexOf(`<> '${md5(prosrc(fn(PREV, name)))}'`);
    const replace = UP.indexOf(`create or replace function public.${name}(`);
    const after = UP.indexOf(`<> '${md5(prosrc(fn(UP, name)))}'`);
    expect(before).toBeGreaterThan(-1);
    expect(before).toBeLessThan(replace);
    expect(after).toBeGreaterThan(replace);
  });
  it("the helper strips the blank fillers and classifies under pg_c_utf8", () => {
    expect(UP).toContain("translate(p_reason, U&'\\2800\\115F\\1160\\3164\\FFA0', '') collate pg_catalog.pg_c_utf8 ~ (\n    '[A-Za-z0-9' ||");
    expect(UP.replace(/--.*$/gm, "")).not.toMatch(/\[\[:alpha:\]|\[\[:digit:\]/);
    expect(UP).toMatch(/language sql immutable parallel safe set search_path = pg_catalog, pg_temp/);
  });
  it("lists exactly the letters and numbers the application accepts, at the Unicode version the list was generated from", () => {
    expect(process.versions.unicode).toBe("17.0");
    const listed = [...UP.matchAll(/^ {4}U&'(.*)' \|\|$/gm)].map((m) => m[1]).join("");
    const cp = (e: string) => parseInt(e.replace(/^\\\+?/, ""), 16);
    const fromSql = [...listed.matchAll(/(\\\+[0-9A-F]{6}|\\[0-9A-F]{4})(?:-(\\\+[0-9A-F]{6}|\\[0-9A-F]{4}))?/g)]
      .flatMap(([, a, b]) => Array.from({ length: cp(b ?? a) - cp(a) + 1 }, (_, i) => cp(a) + i));
    const expected: number[] = [];
    for (let i = 0x80; i <= 0x10FFFF; i++) {
      if (i >= 0xD800 && i <= 0xDFFF) continue;
      if (/[\p{L}\p{N}]/u.test(String.fromCodePoint(i))) expected.push(i);
    }
    expect(fromSql).toEqual(expected);
    for (const c of ["\u0661", "\u00BD", "\u2460", "\uFF11", "\u{10D50}", "\u{105C0}"]) expect(fromSql).toContain(c.codePointAt(0));
  });
  it("grants the helper to nobody and each command to authenticated only", () => {
    for (const role of ["public", "anon", "authenticated", "service_role"]) {
      expect(UP).toContain(`revoke all privileges on function public.adjustment_reason_is_meaningful(text) from ${role};`);
    }
    expect(UP.match(/^grant .*$/gm)).toEqual([
      "grant execute on function public.ensure_visit_bill(uuid, uuid, integer, text, boolean) to authenticated;",
      "grant execute on function public.record_adjusted_appointment_settlement(uuid, uuid, text, integer, text, boolean, integer, integer, text) to authenticated;",
      "grant execute on function public.create_taxed_session_charge_attempt(uuid, uuid, uuid, uuid, uuid, integer, text, uuid, uuid, text, text, text, boolean, text, integer, text)",
    ]);
    for (const f of ["payment_charge_attempts_adjustment_reason_guard()", "payment_charge_attempts_adjustment_reason_immutable()"]) {
      expect(UP).toContain(`revoke all privileges on function public.${f} from public, anon, authenticated, service_role;`);
    }
  });
});

describe("0523 session checkout command", () => {
  const PREV460 = readFileSync("supabase/migrations/0460_card_payment_tax.sql", "utf8");
  const taxed = (sql: string, start: string) => {
    const i = sql.indexOf(start);
    expect(i).toBeGreaterThan(-1);
    return sql.slice(i, sql.indexOf("\n$$;\n", i) + 5);
  };
  it("leaves the 14-argument 0460 command untouched and adds a 16-argument one", () => {
    expect(UP).not.toContain("create or replace function public.create_taxed_session_charge_attempt(");
    const next = taxed(UP, "create function public.create_taxed_session_charge_attempt(");
    expect(next).toContain("p_internal_note text, p_reference_amount_cents integer, p_adjustment_reason text\n) returns table");
    expect(next).toContain("tax_cents, reference_amount_cents, adjustment_reason\n");
    expect(next).toContain("not public.adjustment_reason_is_meaningful(v_reason)");
    const prev = taxed(PREV460, "create function public.create_taxed_session_charge_attempt(");
    expect(UP).toContain(`<> '${md5(prosrc(prev))}'`);
    expect(UP).toContain(`<> '${md5(prosrc(next))}'`);
  });
  it("refuses a weak reason before any lock or write", () => {
    const next = taxed(UP, "create function public.create_taxed_session_charge_attempt(");
    expect(next.indexOf("'adjustment_reason_required'::text")).toBeLessThan(next.indexOf("pg_advisory_xact_lock"));
  });
});

describe("0523 down", () => {
  it.each(NAMES)("restores %s to its 0446 body byte for byte", (name) => {
    expect(fn(DOWN, name)).toBe(fn(PREV, name));
  });
  it("refuses while any charge attempt records a booked price or a reason, before dropping anything", () => {
    const refuse = DOWN.indexOf("where adjustment_reason is not null or reference_amount_cents is not null");
    expect(refuse).toBeGreaterThan(-1);
    for (const drop of ["drop function", "drop trigger", "drop column", "create or replace"]) {
      expect(refuse).toBeLessThan(DOWN.indexOf(drop));
    }
  });
  it("refuses unless the 0523 bodies are live, drops the helper and keeps the grants", () => {
    for (const name of NAMES) {
      expect(DOWN.indexOf(`<> '${md5(prosrc(fn(UP, name)))}'`)).toBeLessThan(DOWN.indexOf(`create or replace function public.${name}(`));
    }
    expect(DOWN).toContain("drop function public.adjustment_reason_is_meaningful(text);");
    expect(DOWN.match(/^grant .*$/gm)).toEqual(UP.match(/^grant .*$/gm)!.slice(0, 2));
  });
});
