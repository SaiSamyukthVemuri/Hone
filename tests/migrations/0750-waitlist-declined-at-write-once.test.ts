import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildCensus, stripComments } from "./helpers/function-census";
import { BLANKET_FUNCTION_GRANT, REQUIRED_REVOKES, grantedRoles, normalizeSql, revokedRoles } from "./helpers/grant-posture";
import { countVersion, fileForVersion } from "./helpers/migration-state";

const DIR = "supabase/migrations";
const FN = "new_client_waitlist_invitations_append_only";
const UP = readFileSync(`${DIR}/${fileForVersion("0750")}`, "utf8");
const DOWN = readFileSync("supabase/rollbacks/0750_waitlist_declined_at_write_once.down.sql", "utf8");
const CHECK = normalizeSql(`if old.declined_at is not null
     and new.declined_at is distinct from old.declined_at then
    raise exception
      'new_client_waitlist_invitations: a decline is recorded once and cannot be changed or cleared'
      using errcode = 'check_violation';
  end if;`);

const files = readdirSync(DIR).filter((f) => f.endsWith(".sql")).sort();
const censusBefore = (end?: string) =>
  buildCensus(files.filter((f) => !end || f < end).map((name) => ({ name, sql: readFileSync(`${DIR}/${name}`, "utf8") })));
const guardIn = (census: ReturnType<typeof censusBefore>) => {
  const defs = [...census.functions.values()].filter((d) => d.schema === "public" && d.name === FN);
  expect(defs).toHaveLength(1);
  return defs[0];
};
/** The body exactly as PostgreSQL stores it in prosrc. */
const storedBody = (sql: string) => {
  const at = sql.indexOf(`create or replace function public.${FN}()`);
  expect(at).toBeGreaterThan(-1);
  const start = sql.indexOf("as $$", at) + "as $$".length;
  return sql.slice(start, sql.indexOf("$$;", start));
};
const md5 = (s: string) => createHash("md5").update(s).digest("hex");
const PREVIOUS = censusBefore(fileForVersion("0750"));
const LATEST = censusBefore();

describe("0750 waitlist decline time is write-once", () => {
  it("opens its own transaction and sets lock_timeout inside it, up and down", () => {
    expect(countVersion("0750")).toBe(1);
    for (const f of [UP, DOWN].map(stripComments)) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout"));
    }
  });

  it("carries over the newest earlier guard body unchanged, plus exactly one check", () => {
    const previous = guardIn(PREVIOUS);
    const up = normalizeSql(stripComments(storedBody(UP)));
    expect(up.split(CHECK)).toHaveLength(2);
    expect(normalizeSql(up.replace(CHECK, ""))).toBe(normalizeSql(previous.body));
  });

  it("each direction refuses unless the live body is the one it replaces", () => {
    const previous = storedBody(readFileSync(`${DIR}/${guardIn(PREVIOUS).file}`, "utf8"));
    expect(UP).toContain(`is distinct from '${md5(previous)}'`);
    expect(DOWN).toContain(`is distinct from '${md5(storedBody(UP))}'`);
    expect(storedBody(DOWN)).toBe(previous);
  });

  it("creates no second function or trigger, grants nothing, and revokes by name", () => {
    for (const sql of [UP, DOWN].map(stripComments)) {
      expect(sql.match(/create\s+(or\s+replace\s+)?function/gi)).toHaveLength(1);
      expect(sql).not.toMatch(/create\s+(constraint\s+)?trigger|alter\s+table|\bgrant\b/i);
      expect(sql).toMatch(/\breturns trigger\nlanguage plpgsql\nset search_path = pg_catalog, pg_temp\nas \$\$/);
      expect(sql).not.toMatch(BLANKET_FUNCTION_GRANT);
      expect(revokedRoles(sql, FN, "")).toEqual(REQUIRED_REVOKES);
      expect(grantedRoles(sql, FN, "")).toEqual([]);
    }
  });

  it("the functions that write declined_at are the three decline commands the DB test runs", () => {
    const setsDeclineTime = (body: string) =>
      body.split(";").some((statement) => {
        const [, change] = statement.split(/\bupdate\s+public\.new_client_waitlist_invitations\b/i);
        const assignments = change?.split(/\bset\b/i)[1]?.split(/\bwhere\b/i)[0].split(",") ?? [];
        return assignments.some((a) => /^declined_at\s*=(?!\s*null\b)/i.test(a.trim()));
      });
    const writers = [...LATEST.functions.values()]
      .filter((d) => setsDeclineTime(d.body))
      .map((d) => d.name)
      .sort();
    expect(writers).toEqual([
      "decline_new_client_waitlist_invitation",
      "decline_waitlist_invitation_times_unsuitable",
      "decline_waitlist_invitation_with_answers",
    ]);
  });
});
