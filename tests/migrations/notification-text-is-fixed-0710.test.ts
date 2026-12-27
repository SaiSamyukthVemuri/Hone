import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { countVersion, fileForVersion, isRepoMax, migrationFiles } from "./helpers/migration-state";

const UP = readFileSync(`supabase/migrations/${fileForVersion("0710")}`, "utf8");
const DOWN = readFileSync("supabase/rollbacks/0710_notification_text_is_fixed.down.sql", "utf8");
const squash = (s: string) => stripComments(s).replace(/\s+/g, " ").trim();
const T = "public.practitioner_notifications";

describe("0710 direct rights on the notification table", () => {
  it("is the newest migration, in one transaction with a lock timeout, up and down", () => {
    expect(countVersion("0710")).toBe(1);
    expect(isRepoMax("0710")).toBe(true);
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout"));
    }
  });
  it("takes every client right away and gives back exactly reading and read_at", () => {
    const outside = squash(UP).replace(/do \$after\$.*\$after\$; /, "");
    expect(outside).toBe(
      `begin; set local lock_timeout = '5s'; revoke all on table ${T} from public, anon, authenticated; grant select on table ${T} to authenticated; grant update (read_at) on table ${T} to authenticated; commit;`,
    );
  });
  it("the application changes no other column through the signed-in client", () => {
    const source = readFileSync("app/(app)/notifications/actions.ts", "utf8");
    const updates = [...source.matchAll(/\.update\(\{\s*(\w+)[^}]*\}\)/g)];
    expect(updates.map((m) => m[1])).toEqual(["read_at", "read_at"]);
    expect(updates.every((m) => !m[0].includes(","))).toBe(true);
  });
  it("no other migration grants a right on this table, whatever its number", () => {
    for (const f of migrationFiles().filter((x) => !/^(0070|0710)_/.test(x))) {
      expect(squash(readFileSync(`supabase/migrations/${f}`, "utf8")), f).not.toMatch(/grant [^;]* on (table )?(public\.)?practitioner_notifications\b/);
    }
  });
});
