import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";
import { fileForVersion } from "./helpers/migration-state";

const UP = readFileSync(`supabase/migrations/${fileForVersion("0663")}`, "utf8");
const DOWN = readFileSync("supabase/rollbacks/0663_shared_number_by_itself.down.sql", "utf8");

describe("0663 the shared number by itself", () => {
  it("opens its own transaction with lock_timeout inside it, up and down", () => {
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f.trimEnd().endsWith("commit;")).toBe(true);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout"));
    }
  });
  it("names the rows of every update and delete: calls through the API refuse one without", () => {
    const writes = stripComments(UP).match(/\b(?:update\s+public\.[^;]*?\bset\b|delete\s+from\s)[^;]*;/gi) ?? [];
    expect(writes.length).toBeGreaterThan(1);
    expect(writes.filter((write) => !/\bwhere\b/i.test(write))).toEqual([]);
  });
});
