import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { normalizeSql } from "./helpers/grant-posture";
import { fileForVersion, isRepoMax } from "./helpers/migration-state";

// 0708: source contract. Behaviour is proved in tests/db/one-chart-per-visit.db.test.ts.
const raw = (path: string) => readFileSync(path, "utf8");
const UP_RAW = raw(`supabase/migrations/${fileForVersion("0708")}`);
const DOWN_RAW = raw("supabase/rollbacks/0708_charts_per_visit.down.sql");
const fn = (sql: string, name: string) => {
  const from = sql.lastIndexOf(`create or replace function public.${name}(`);
  expect(from).toBeGreaterThan(-1);
  return sql.slice(from, sql.indexOf("\n$$;", from));
};
const code = (sql: string) => normalizeSql(sql.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n"));

describe("0708 one chart for each visit, or one for each treatment", () => {
  it("is the newest migration, and both files run in their own transaction with a lock timeout", () => {
    expect(isRepoMax("0708")).toBe(true);
    for (const sql of [UP_RAW, DOWN_RAW]) expect(code(sql).trim()).toMatch(/^begin;\s*set local lock_timeout = '5s';[\s\S]*commit;$/);
  });
  it("every studio starts with one chart for each visit", () => {
    expect(code(UP_RAW)).toContain("add column separate_chart_per_treatment boolean not null default false");
    expect(code(UP_RAW)).not.toMatch(/update public\.studios/);
  });
  it("reads the choice under the visit's lock, and takes that lock after the coalesce lock and before any row lock", () => {
    for (const name of ["start_session", "link_chart_to_appointment"]) {
      const body = code(fn(UP_RAW, name));
      const at = ["hashtextextended(", "appointment_settlement_lock_key(p_appointment_id)", "separate_chart_per_treatment into"].map((s) => body.indexOf(s));
      expect(at[0], name).toBeGreaterThan(-1);
      expect(at[1], name).toBeGreaterThan(at[0]!);
      expect(at[2], name).toBeGreaterThan(at[1]!);
      expect(body.indexOf("for update"), name).toBeGreaterThan(at[1]!);
    }
  });
  it("each file names the bodies it expects to find, and stops on any other", () => {
    const body = (sql: string, name: string) => fn(sql, name).split("as $$")[1]! + "\n";
    const md5 = (text: string) => createHash("md5").update(text).digest("hex");
    for (const name of ["start_session", "link_chart_to_appointment"]) {
      expect(UP_RAW).toContain(`'${md5(body(DOWN_RAW, name))}'`);
      expect(DOWN_RAW).toContain(`'${md5(body(UP_RAW, name))}'`);
    }
  });
  it("the older start_session with four parameters only calls the one with five, and its text is checked", () => {
    const old = raw(`supabase/migrations/${fileForVersion("0181")}`);
    const wrapper = fn(old, "start_session").split("as $$")[1]! + "\n";
    expect(code(wrapper)).toContain("from public.start_session(");
    expect(code(wrapper)).not.toMatch(/insert into|update public/);
    expect(UP_RAW).toContain(`('public.start_session(uuid, text, uuid, integer)', '${createHash("md5").update(wrapper).digest("hex")}')`);
  });
  it("the way back is the text of 0241 and 0516, letter by letter, and drops the column", () => {
    expect(fn(DOWN_RAW, "start_session")).toBe(fn(raw(`supabase/migrations/${fileForVersion("0241")}`), "start_session"));
    expect(fn(DOWN_RAW, "link_chart_to_appointment")).toBe(fn(raw(`supabase/migrations/${fileForVersion("0516")}`), "link_chart_to_appointment"));
    expect(code(DOWN_RAW)).toContain("drop column if exists separate_chart_per_treatment");
  });
});
