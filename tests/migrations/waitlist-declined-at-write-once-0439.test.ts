import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildCensus, stripComments } from "./helpers/function-census";
import { BLANKET_FUNCTION_GRANT, REQUIRED_REVOKES, grantedRoles, normalizeSql, revokedRoles } from "./helpers/grant-posture";
import { countVersion, fileForVersion } from "./helpers/migration-state";

// 0439 (HON-170): an invitation's declined_at is write-once, for every role.
// Source contract; behaviour is proved in tests/db/waitlist-declined-at-write-once.db.test.ts.
// NO isRepoMax pin: other open PRs claim nearby numbers, so a pin here goes red in composition (as 0408 notes).
const UP = readFileSync(`supabase/migrations/${fileForVersion("0439")}`, "utf8");
const DOWN = readFileSync("supabase/rollbacks/0439_waitlist_declined_at_write_once.down.sql", "utf8");
const PREVIOUS = readFileSync(`supabase/migrations/${fileForVersion("0200")}`, "utf8");
const FN = "new_client_waitlist_invitations_append_only";
const ARM = normalizeSql(`if old.declined_at is not null
     and new.declined_at is distinct from old.declined_at then
    raise exception
      'new_client_waitlist_invitations: a decline is recorded once and cannot be changed or cleared'
      using errcode = 'check_violation';
  end if;`);

const DIR = "supabase/migrations";
const files = readdirSync(DIR).filter((f) => f.endsWith(".sql")).sort();
const guardAfter = (upTo?: string) => {
  const census = buildCensus(files.filter((f) => !upTo || f < upTo).map((name) => ({ name, sql: readFileSync(`${DIR}/${name}`, "utf8") })));
  const defs = [...census.functions.values()].filter((d) => d.schema === "public" && d.name === FN);
  expect(defs).toHaveLength(1);
  return defs[0];
};
const block = (sql: string) => {
  const i = sql.indexOf(`create or replace function public.${FN}()`);
  expect(i).toBeGreaterThan(-1);
  return sql.slice(i, sql.indexOf("\n$$;\n", i) + "\n$$;\n".length);
};

describe("0439 waitlist declined_at write-once", () => {
  it("is one file that opens its own transaction and arms lock_timeout inside it, up and down", () => {
    expect(countVersion("0439")).toBe(1);
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout"));
    }
  });

  it("redefines the existing guard only: no new function, no new trigger, no grant", () => {
    const c = stripComments(UP);
    expect(c.match(/create\s+(or\s+replace\s+)?function/gi)).toHaveLength(1);
    expect(c).not.toMatch(/create\s+(constraint\s+)?trigger/i);
    expect(c).not.toMatch(/\bgrant\b/i);
    expect(c).not.toMatch(BLANKET_FUNCTION_GRANT);
    expect(revokedRoles(c, FN, "")).toEqual(REQUIRED_REVOKES);
    expect(grantedRoles(c, FN, "")).toEqual([]);
  });

  it("the live guard is 0439's: 0200's body unchanged plus exactly one declined_at write-once arm", () => {
    const live = guardAfter();
    expect(live.file).toBe(fileForVersion("0439"));
    const body = normalizeSql(live.body);
    expect(body.split(ARM)).toHaveLength(2);
    const before = guardAfter(fileForVersion("0439"));
    expect(before.file).toBe(fileForVersion("0200"));
    expect(normalizeSql(body.replace(ARM, ""))).toBe(normalizeSql(before.body));
  });

  it("the down file restores the 0200 guard byte-for-byte and restates its revokes", () => {
    const original = block(PREVIOUS);
    expect(original.length).toBeGreaterThan(1000);
    expect(DOWN.split(original)).toHaveLength(2);
    const c = stripComments(DOWN);
    expect(revokedRoles(c, FN, "")).toEqual(REQUIRED_REVOKES);
    expect(c).not.toMatch(/\bgrant\b/i);
    expect(c).not.toContain("declined_at");
  });
});
