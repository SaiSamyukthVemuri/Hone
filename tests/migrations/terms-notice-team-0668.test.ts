import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { fileForVersion } from "./helpers/migration-state";

// 0668: source contract. Behaviour is proved in tests/db/terms-notice-0607.db.test.ts.
const read = (path: string) => stripComments(readFileSync(path, "utf8")).replace(/\s+/g, " ").trim();
const BEFORE = read(`supabase/migrations/${fileForVersion("0607")}`);
const UP = read(`supabase/migrations/${fileForVersion("0668")}`);
const DOWN = read("supabase/rollbacks/0668_terms_notice_team.down.sql");
const NAMES = ["terms_notice_accepted_on", "terms_notice_studios", "choose_terms_notice", "queue_terms_notices"];
const functionIn = (sql: string, name: string) => {
  const from = sql.indexOf(`function public.${name}(`);
  return sql.slice(from, sql.indexOf("$$;", from) + 3);
};
const made = (sql: string) => [...sql.matchAll(/create or replace function public\.(\w+)/g)].map((m) => m[1]).sort();

describe("0668 the email about new Terms goes to the whole team", () => {
  it("replaces four functions, adds one view nobody can read directly, and touches no table, row or index", () => {
    for (const sql of [UP, DOWN]) {
      expect(made(sql)).toEqual([...NAMES].sort());
      expect(sql).not.toMatch(/\b(create table|alter table|grant|create unique index|create trigger|cron)\b/);
      expect(sql).toMatch(/^begin; set local lock_timeout = '5s';.*commit;$/);
    }
    expect(UP).toContain("create view public.terms_notice_people with (security_invoker = true)");
    expect(UP).toContain("revoke all on public.terms_notice_people from public, anon, authenticated, service_role;");
    expect(DOWN).toContain("drop view public.terms_notice_people;");
  });

  it("reads receptionists from their own table", () => {
    expect(UP).toContain("union all select r.id, r.studio_id, r.user_id, 'receptionist', r.active");
    for (const name of NAMES) expect(functionIn(UP, name), name).not.toContain("public.practitioners");
  });

  it("differs from 0607 only in who counts, the role and the words, and the way back is 0607 again", () => {
    const back = (sql: string) => sql.replaceAll("public.terms_notice_people p", "public.practitioners p").replaceAll(" and p.role = 'owner'", "").replaceAll("'role', p.role, ", "").replaceAll("'people'", "'owners'").replaceAll("50 people", "50 owners");
    for (const name of NAMES) {
      expect(back(functionIn(UP, name)), name).toBe(back(functionIn(BEFORE, name)));
      expect(functionIn(UP, name), name).not.toContain("p.role = 'owner'");
      expect(functionIn(DOWN, name), name).toBe(functionIn(BEFORE, name));
    }
  });
});
