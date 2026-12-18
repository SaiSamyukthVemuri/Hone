import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isRepoMax } from "./helpers/migration-state";

// 0562 (HON-70): source contract. Behaviour is proved on a real database by tests/db/subscription-notice-owner-claim-0562.db.test.ts.
const up = readFileSync("supabase/migrations/0562_subscription_notice_owner_claim.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0562_subscription_notice_owner_claim.down.sql", "utf8");

describe("0562 subscription notice owner claim", () => {
  it("is the repository maximum while nothing sits above it", () => {
    expect(isRepoMax("0562")).toBe(true);
  });

  it("orders its apply before the application and wraps both directions in a transaction", () => {
    expect(up).toContain("-- ORDER: apply BEFORE the application change ships");
    for (const f of [up, down]) {
      expect(f.indexOf("begin;")).toBeGreaterThanOrEqual(0);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout = '5s'"));
      expect(f.trimEnd().endsWith("commit;")).toBe(true);
    }
  });

  it("revokes from public, anon and authenticated by name and grants service_role only", () => {
    expect(up).toContain("revoke all privileges on function public.claim_hone_subscription_notice_for_owner() from public, anon, authenticated;");
    expect(up).toContain("grant execute on function public.claim_hone_subscription_notice_for_owner() to service_role;");
    expect(up).not.toMatch(/grant execute on function public\.claim_hone_subscription_notice_for_owner\(\) to (anon|authenticated)/);
  });

  it("reads the same due-notice view, changes no table or view, and the rollback drops only the function", () => {
    expect(up).toContain("from public.hone_due_subscription_notices d");
    expect(up).not.toMatch(/create (or replace )?view|alter table|create table|create policy/i);
    expect(down).toContain("drop function public.claim_hone_subscription_notice_for_owner();");
  });
});
