import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { normalizeSql } from "./helpers/grant-posture";
import { countVersion, fileForVersion } from "./helpers/migration-state";

// Source contract. Behaviour is proved in tests/db/paid-offers-0633.db.test.ts.
const raw = { up: readFileSync(`supabase/migrations/${fileForVersion("0633")}`, "utf8"), down: readFileSync("supabase/rollbacks/0633_paid_offers.down.sql", "utf8") };
const UP = normalizeSql(stripComments(raw.up));
const DOWN = normalizeSql(stripComments(raw.down));
const bodies = (sql: string) => new Map([...sql.matchAll(/^create or replace function public\.(\w+)\([\s\S]*?\$\$([\s\S]*?)\$\$;/gm)].map((m) => [m[1]!, createHash("md5").update(m[2]!).digest("hex")]));
const named = (sql: string) => new Map([...sql.matchAll(/\('public\.(\w+)\([^']*', '([0-9a-f]{32})'\)/g)].map((m) => [m[1]!, m[2]!]));

describe("0633", () => {
  it("exists once, and both files run in their own transaction with a lock timeout", () => {
    expect(countVersion("0633")).toBe(1);
    for (const sql of [UP, DOWN]) {
      expect(sql.trimStart().startsWith(normalizeSql("begin; set local lock_timeout = '5s';"))).toBe(true);
      expect(sql.trimEnd().endsWith("commit;")).toBe(true);
    }
  });
  it("replaces eight commands, checks the text it replaces, and each file names the text of the other", () => {
    expect(bodies(raw.up).size).toBe(8);
    expect(named(raw.down)).toEqual(bodies(raw.up));
    expect(named(raw.up.split("-- Called, not replaced:")[0]!)).toEqual(bodies(raw.down));
  });
  it("only an owner's own read is open to a signed-in person", () => {
    expect([...UP.matchAll(/grant execute on function public\.(\w+)[^;]*\bto (?:public|anon|authenticated)/g)].map((m) => m[1])).toEqual(["my_new_offer"]);
  });
  it("the way back refuses while a paid offer exists", () => expect(DOWN).toContain("a paid offer exists"));
});
