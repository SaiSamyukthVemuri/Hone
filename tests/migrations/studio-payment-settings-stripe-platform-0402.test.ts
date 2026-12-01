import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// 0402: studio_payment_settings.stripe_platform (#1821 / HON-90, Codex P1). Source contract; behaviour is proved in
// tests/db/studio-payment-settings-stripe-platform-0402.db.test.ts.
const UP = readFileSync("supabase/migrations/0402_studio_payment_settings_stripe_platform.sql", "utf8");
const DOWN = readFileSync("supabase/rollbacks/0402_studio_payment_settings_stripe_platform.down.sql", "utf8");
const code = (s: string) => s.replace(/--[^\n]*/g, "");

describe("0402 is shaped like a sealed migration", () => {
  it("opens its own transaction and arms lock_timeout inside it, up and down", () => {
    for (const f of [UP, DOWN]) {
      expect(f).toMatch(/^begin;$/m);
      expect(f).toMatch(/^commit;$/m);
      expect(f.indexOf("begin;")).toBeLessThan(f.indexOf("set local lock_timeout"));
    }
  });
  it("adds ONE nullable column with NO default, and no function, trigger, policy, index or grant", () => {
    const c = code(UP);
    expect(c).toMatch(/add column if not exists stripe_platform text;/);
    expect(c).not.toMatch(/stripe_platform text[^;]*\b(default|not null)\b/i);
    expect(c).not.toMatch(/\b(create|alter|drop)\s+(function|trigger|policy|index|type)\b/i);
    expect(c).not.toMatch(/\b(create|drop)\s+table\b/i);
    expect(c).not.toMatch(/\b(grant|revoke)\b/i);
    expect(c).not.toMatch(/delete\s+from|insert\s+into|truncate/i);
  });
  it("constrains the value to CA or US and requires an account for a recorded platform", () => {
    const c = code(UP);
    expect(c).toMatch(/check \(stripe_platform is null or stripe_platform in \('CA', 'US'\)\)/);
    expect(c).toMatch(/check \(stripe_platform is null or stripe_account_id is not null\)/);
  });
  it("backfills ONLY rows that have an account and no platform, and only to CA", () => {
    const upd = code(UP).match(/update public\.studio_payment_settings[\s\S]*?;/)?.[0] ?? "";
    expect(upd).toMatch(/set stripe_platform = 'CA'/);
    expect(upd).toMatch(/where stripe_account_id is not null\s+and stripe_platform is null/);
    expect(code(UP).match(/update public\./g)).toHaveLength(1);
  });
  it("the down file drops both constraints and the column, and nothing else", () => {
    const c = code(DOWN);
    expect(c).toMatch(/drop constraint if exists studio_payment_settings_stripe_platform_account_check/);
    expect(c).toMatch(/drop constraint if exists studio_payment_settings_stripe_platform_check/);
    expect(c).toMatch(/drop column if exists stripe_platform/);
    expect(c).not.toMatch(/\b(create|insert|update|delete)\b/i);
  });
});
