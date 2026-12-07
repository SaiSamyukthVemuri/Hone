import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// 0404 (#1821 Codex P2 u7OT). Source contract; behaviour is proved in tests/db/complete-stripe-account-provisioning-platform-0404.db.test.ts.
const UP = readFileSync("supabase/migrations/0404_complete_stripe_account_provisioning_records_platform.sql", "utf8");
const DOWN = readFileSync("supabase/rollbacks/0404_complete_stripe_account_provisioning_records_platform.down.sql", "utf8");
const ORIGINAL = readFileSync("supabase/migrations/0103_mode_scoped_stripe_connect_provisioning.sql", "utf8");
const code = (s: string) => s.replace(/--[^\n]*/g, "");

describe("0404 is shaped like a sealed migration", () => {
  it("opens its own transaction and arms lock_timeout inside it, up and down", () => {
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout"));
    }
  });
  it("drops the four-argument function and creates ONE five-argument function with a defaulted platform (no ambiguous overload)", () => {
    const c = code(UP);
    expect(c).toMatch(/drop function if exists public\.complete_stripe_account_provisioning\(uuid, uuid, text, boolean\);/);
    expect(c).toMatch(/create function public\.complete_stripe_account_provisioning\([\s\S]*p_stripe_platform\s+text default null/);
    expect(c).not.toMatch(/create or replace function/);
  });
  it("binds the account and the owner in the same INSERT ... ON CONFLICT, and never overwrites a recorded owner", () => {
    const c = code(UP);
    expect(c).toMatch(/insert into public\.studio_payment_settings\s*\(studio_id, stripe_account_id, stripe_livemode, stripe_platform,/);
    expect(c).toMatch(/coalesce\(p_stripe_platform, 'CA'\)/);
    expect(c).toMatch(/stripe_platform\s+is null\)/);
    expect(c).toMatch(/refusing to record it as owned by/);
  });
  it("revokes from public, anon, authenticated AND service_role by name, then grants service_role only", () => {
    const c = code(UP);
    expect(c).toMatch(/revoke execute on function public\.complete_stripe_account_provisioning\(uuid, uuid, text, boolean, text\)\s+from public, anon, authenticated, service_role;/);
    expect(c).toMatch(/grant execute on function public\.complete_stripe_account_provisioning\(uuid, uuid, text, boolean, text\)\s+to service_role;/);
    expect(c.match(/\bgrant\b/gi)).toHaveLength(1);
  });
  it("the down file is IDEMPOTENT: it drops both the five- and the four-argument function before creating the four-argument one", () => {
    const c = code(DOWN);
    expect(c).toMatch(/drop function if exists public\.complete_stripe_account_provisioning\(uuid, uuid, text, boolean, text\);/);
    expect(c).toMatch(/drop function if exists public\.complete_stripe_account_provisioning\(uuid, uuid, text, boolean\);/);
    expect(c.indexOf("drop function if exists public.complete_stripe_account_provisioning(uuid, uuid, text, boolean);")).toBeLessThan(c.indexOf("create or replace function"));
  });
  it("the down file's function text is BYTE-EQUAL to the 0103 function block (comments and whitespace included)", () => {
    const i = ORIGINAL.indexOf("create or replace function public.complete_stripe_account_provisioning(");
    const block = ORIGINAL.slice(i, ORIGINAL.indexOf("\n$$;\n", i) + "\n$$;\n".length);
    expect(block.length).toBeGreaterThan(1000);
    expect(DOWN.split(block)).toHaveLength(2); // present exactly once, unchanged
    expect(DOWN).toContain("-- Reject blank-string Stripe Account IDs"); // a 0103 comment survived
  });
  it("the down file keeps the 0103 service_role-only grants and never mentions the platform argument in the function", () => {
    const c = code(DOWN);
    expect(c).toMatch(/from public, anon, authenticated, service_role;/);
    expect(c).toMatch(/to service_role;/);
    expect(c).not.toMatch(/p_stripe_platform|stripe_platform/);
  });
});
