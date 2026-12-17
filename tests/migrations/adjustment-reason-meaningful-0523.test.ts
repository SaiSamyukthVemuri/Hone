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
  it("adds no table constraint and writes no rows", () => {
    const outside = NAMES.reduce((sql, name) => sql.replace(fn(sql, name), ""), UP);
    expect(outside).not.toMatch(/alter table|add constraint|^\s*(insert|update|delete)\b/im);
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
    expect(UP).toContain("translate(p_reason, U&'\\2800\\115F\\1160\\3164\\FFA0', '') collate pg_catalog.pg_c_utf8 ~ (\n    '[[:alpha:]0-9' ||");
    expect(UP).toMatch(/language sql immutable parallel safe set search_path = pg_catalog, pg_temp/);
  });
  it("lists exactly the number characters the application accepts that pg_c_utf8 does not class as Alphabetic", () => {
    const listed = [...UP.matchAll(/^ {4}U&'(.*)' \|\|$/gm)].map((m) => m[1]).join("");
    const cp = (e: string) => parseInt(e.replace(/^\\\+?/, ""), 16);
    const fromSql = [...listed.matchAll(/(\\\+[0-9A-F]{6}|\\[0-9A-F]{4})(?:-(\\\+[0-9A-F]{6}|\\[0-9A-F]{4}))?/g)]
      .flatMap(([, a, b]) => Array.from({ length: cp(b ?? a) - cp(a) + 1 }, (_, i) => cp(a) + i));
    const expected: number[] = [];
    for (let i = 0x80; i <= 0x10FFFF; i++) {
      if (i >= 0xD800 && i <= 0xDFFF) continue;
      const c = String.fromCodePoint(i);
      if (/\p{N}/u.test(c) && !/\p{Alphabetic}/u.test(c)) expected.push(i);
    }
    expect(fromSql).toEqual(expected);
    for (const c of ["\u0661", "\u00BD", "\u2460", "\uFF11"]) expect(fromSql).toContain(c.codePointAt(0));
  });
  it("grants the helper to nobody and each command to authenticated only", () => {
    for (const role of ["public", "anon", "authenticated", "service_role"]) {
      expect(UP).toContain(`revoke all privileges on function public.adjustment_reason_is_meaningful(text) from ${role};`);
    }
    expect(UP.match(/^grant .*$/gm)).toEqual([
      "grant execute on function public.ensure_visit_bill(uuid, uuid, integer, text, boolean) to authenticated;",
      "grant execute on function public.record_adjusted_appointment_settlement(uuid, uuid, text, integer, text, boolean, integer, integer, text) to authenticated;",
    ]);
  });
});

describe("0523 down", () => {
  it.each(NAMES)("restores %s to its 0446 body byte for byte", (name) => {
    expect(fn(DOWN, name)).toBe(fn(PREV, name));
  });
  it("refuses unless the 0523 bodies are live, drops the helper and keeps the grants", () => {
    for (const name of NAMES) {
      expect(DOWN.indexOf(`<> '${md5(prosrc(fn(UP, name)))}'`)).toBeLessThan(DOWN.indexOf(`create or replace function public.${name}(`));
    }
    expect(DOWN).toContain("drop function public.adjustment_reason_is_meaningful(text);");
    expect(DOWN.match(/^grant .*$/gm)).toEqual(UP.match(/^grant .*$/gm));
  });
});
