import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { normalizeSql } from "./helpers/grant-posture";
import { countVersion } from "./helpers/migration-state";

// 0599 and 0600: source contract. Behaviour is proved in tests/db/studio-agreements-0599.db.test.ts and studio-agreement-rules-0600.db.test.ts.
const read = (path: string) => normalizeSql(stripComments(readFileSync("supabase/" + path, "utf8")));
const TABLES = read("migrations/0599_studio_agreements.sql");
const RULES = read("migrations/0600_studio_agreement_rules.sql");
const DOWN = [read("rollbacks/0599_studio_agreements.down.sql"), read("rollbacks/0600_studio_agreement_rules.down.sql")];
const outside = (sql: string) => sql.replace(/create function[\s\S]*?\$\$;/g, "").replace(/do \$\$[\s\S]*?\$\$;/g, "");
const created = (sql: string) => [...sql.matchAll(/create function public\.(\w+)\s*\(/g)].map((m) => m[1]);

describe("0599 and 0600, studio agreements", () => {
  it("each exists once", () => {
    expect([countVersion("0599"), countVersion("0600")]).toEqual([1, 1]);
  });

  it("each file runs in its own transaction with a lock timeout", () => {
    for (const sql of [TABLES, RULES, ...DOWN]) {
      expect(sql.trimStart().startsWith(normalizeSql("begin; set local lock_timeout = '5s';"))).toBe(true);
      expect(sql.trimEnd().endsWith("commit;")).toBe(true);
    }
  });

  it("replaces only the subscription lock and one read of the seat count, after checking each body, and touches no row at apply", () => {
    expect(TABLES).not.toMatch(/create or replace/i);
    expect([...RULES.matchAll(/create or replace function public\.(\w+)/g)].map((m) => m[1])).toEqual(["check_hone_new_work_allowed"]);
    expect(RULES.indexOf("20906a31524b5bd93b61b85e679bbf63")).toBeLessThan(RULES.indexOf("create or replace"));
    expect(DOWN[1]).toContain("create or replace function public.check_hone_new_work_allowed()");
    for (const sql of [RULES, DOWN[1]]) expect(sql).toContain("to_regprocedure('public.hone_team_seat_counts(uuid)')");
    for (const sql of [TABLES, RULES]) {
      expect(sql).not.toMatch(/drop |alter table public\.(?!%i)/i);
      expect(outside(sql)).not.toMatch(/\b(update|delete from|insert into|truncate) public\./);
    }
  });

  it("revokes every new function by name, and only three are for a signed-in person", () => {
    const list = TABLES.slice(TABLES.search(/p\.proname in ?\(/));
    expect(created(TABLES)).toHaveLength(30);
    for (const name of created(TABLES)) expect(list).toContain("'" + name + "'");
    const revoked = RULES.slice(RULES.indexOf("revoke all on function"));
    for (const name of created(RULES)) expect(revoked).toContain("public." + name + "()");
    const forPeople = [...TABLES.matchAll(/grant execute on function public\.(\w+)\s*\([^)]*\)\s*to authenticated;/g)].map((m) => m[1]);
    expect(forPeople).toEqual(["my_studio_offers", "my_hone_agreement", "my_access_ending"]);
  });

  it("the way back drops every function and trigger", () => {
    for (const [up, down] of [[TABLES, DOWN[0]], [RULES, DOWN[1]]]) {
      for (const name of created(up)) expect(down).toContain("drop function public." + name + "(");
    }
    for (const [, name] of RULES.matchAll(/create (?:constraint )?trigger (\w+)/g)) expect(DOWN[1]).toContain("drop trigger " + name + " on ");
  });
});
