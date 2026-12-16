import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isRepoMax } from "./helpers/migration-state";

const up = readFileSync("supabase/migrations/0498_owner_tax_confirmation.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0498_owner_tax_confirmation.down.sql", "utf8");

describe("0498 owner confirmation release contract", () => {
  it("is the repository maximum while nothing sits above it", () => {
    expect(isRepoMax("0498")).toBe(true);
  });
  it("keeps both directions transactional and leaves rollout decisions to a separate release", () => {
    for (const sql of [up, down]) {
      expect(sql).toMatch(/^begin;\s+set local lock_timeout = '5s';/m);
      expect(sql.trimEnd().endsWith("commit;")).toBe(true);
      expect(sql).not.toMatch(/(?:insert into|update|delete from)\s+public\.platform_rollouts?\b/i);
    }
    expect(down.indexOf("Owner tax setup used")).toBeGreaterThan(0);
    expect(down.indexOf("drop function public.confirm_studio_tax_collection")).toBeGreaterThan(down.indexOf("Owner tax setup used"));
  });
});
