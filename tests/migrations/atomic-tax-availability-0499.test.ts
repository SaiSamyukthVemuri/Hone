import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { countVersion, fileForVersion } from "./helpers/migration-state";

const up = readFileSync("supabase/migrations/0499_atomic_tax_availability.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0499_atomic_tax_availability.down.sql", "utf8");

describe("0499 atomic tax availability release contract", () => {
  it("retains exactly one original atomic availability migration", () => {
    expect(countVersion("0499")).toBe(1);
    expect(fileForVersion("0499")).toBe("0499_atomic_tax_availability.sql");
  });
  it("retains the existing command grants and wraps both directions in transactions", () => {
    for (const sql of [up, down]) {
      expect(sql).toMatch(/^begin;\s+set local lock_timeout = '5s';/m);
      expect(sql.trimEnd().endsWith("commit;")).toBe(true);
      expect(sql).not.toMatch(/drop function|grant execute/i);
      expect(sql.match(/create or replace function/g)).toHaveLength(2);
    }
  });
});
