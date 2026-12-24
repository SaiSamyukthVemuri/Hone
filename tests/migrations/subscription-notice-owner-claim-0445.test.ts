import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { versionsAbove } from "./helpers/migration-state";

// 0445 (HON-70): source contract. Behaviour is proved on a real database by tests/db/subscription-notice-owner-claim-0445.db.test.ts.
const up = readFileSync("supabase/migrations/0445_owner_subscription_notice_claim.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0445_owner_subscription_notice_claim.down.sql", "utf8");

describe("0445 subscription notice owner claim", () => {
  it("uses the existing claim without adding a duplicate migration", () => {
    expect(versionsAbove("0445")).not.toContain("0562");
  });

  it("orders its apply before the application and wraps both directions in a transaction", () => {
    expect(up).toContain("-- ORDER: apply this BEFORE the application change ships");
    for (const f of [up, down]) {
      expect(f.indexOf("begin;")).toBeGreaterThanOrEqual(0);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout = '5s'"));
      expect(f.trimEnd().endsWith("commit;")).toBe(true);
    }
  });

  it("revokes from public, anon and authenticated by name and grants service_role only", () => {
    expect(up).toContain("revoke all on function public.claim_hone_owner_subscription_notice() from public, anon, authenticated, service_role;");
    expect(up).toContain("grant execute on function public.claim_hone_owner_subscription_notice() to service_role;");
    expect(up).not.toMatch(/grant execute on function public\.claim_hone_owner_subscription_notice\(\) to (anon|authenticated)/);
  });

  it("reads the same due-notice view, changes no table or view, and the rollback drops only the function", () => {
    expect(up).toContain("from public.hone_due_subscription_notices d");
    expect(up).not.toMatch(/create (or replace )?view|alter table|create table|create policy/i);
    expect(down).toContain("drop function if exists public.claim_hone_owner_subscription_notice();");
  });
});
