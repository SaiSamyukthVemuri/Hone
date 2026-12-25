import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { normalizeSql } from "./helpers/grant-posture";
import { countVersion, fileForVersion } from "./helpers/migration-state";

// Source contract. Behaviour is proved in tests/db/studio-access-controls-0632.db.test.ts.
const read = (path: string) => normalizeSql(stripComments(readFileSync(path, "utf8")));
const UP = read(`supabase/migrations/${fileForVersion("0632")}`);
const DOWN = read("supabase/rollbacks/0632_studio_access_controls.down.sql");

describe("0632", () => {
  it("exists once, and both files run in their own transaction with a lock timeout", () => {
    expect(countVersion("0632")).toBe(1);
    for (const sql of [UP, DOWN]) {
      expect(sql.trimStart().startsWith(normalizeSql("begin; set local lock_timeout = '5s';"))).toBe(true);
      expect(sql.trimEnd().endsWith("commit;")).toBe(true);
    }
  });
  it("replaces one command only, and the way back holds the version of 0630", () => {
    expect([...UP.matchAll(/create or replace function public\.(\w+)/g)].map((m) => m[1])).toEqual(["sync_hone_subscription_changes"]);
    const old = read("supabase/migrations/0630_admin_money_and_periods.sql");
    const body = old.slice(old.indexOf("create function public.sync_hone_subscription_changes"));
    const text = body.slice("create ".length, body.indexOf("$$;", 200) + 3);
    expect(DOWN).toContain("create or replace " + text);
  });
  it("never deletes a studio, a client or a file, and the sessions it ends are sign-ins", () => {
    expect([...UP.matchAll(/delete from (\S+)/g)].map((m) => m[1])).toEqual(["auth.sessions", "public.service_practitioners", "public.hone_studio_closure_members"]);
    expect(UP).not.toMatch(/drop table|truncate/);
  });
  it("gives no right to a signed-in or anonymous person", () => expect(UP).not.toMatch(/grant [^;]* to (public|anon|authenticated)/));
});
