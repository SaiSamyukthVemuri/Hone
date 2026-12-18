import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isRepoMax } from "./helpers/migration-state";

const up = readFileSync("supabase/migrations/0513_sms_allowlist_alarm_daily_claim.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0513_sms_allowlist_alarm_daily_claim.down.sql", "utf8");
const ALARM = readFileSync("lib/sms/allowlist-alarm.ts", "utf8");

describe("0513 allowlist alarm daily claim", () => {
  it("is the repository maximum while nothing sits above it", () => {
    expect(isRepoMax("0513")).toBe(true);
  });
  it("wraps both directions in a transaction with a lock timeout", () => {
    for (const sql of [up, down]) {
      expect(sql).toMatch(/^begin;\s+set local lock_timeout = '5s';/m);
      expect(sql).toMatch(/^commit;\s*$/m);
    }
  });
  it("keys the claim on the studio and an IMMUTABLE UTC day, only for the alarm event", () => {
    expect(up).toMatch(/create unique index ops_alerts_sms_allowlist_alarm_daily_claim\s+on public\.ops_alerts \(\(safe_details->>'studio_id'\), \(\(created_at at time zone 'UTC'\)::date\)\)\s+where event = 'sms_active_studio_not_allowlisted';/);
    expect(up).not.toMatch(/date_trunc/);
    expect(ALARM).toContain('export const ALLOWLIST_ALARM_EVENT = "sms_active_studio_not_allowlisted";');
  });
  it("grants nothing, changes no policy and writes no row", () => {
    expect(up).not.toMatch(/^\s*(grant|revoke|create policy|alter policy|insert into|update |delete from)/im);
  });
  it("the alarm claims through the index instead of a read-then-insert", () => {
    expect(ALARM).toMatch(/claimOpsAlertOnce\(/);
    expect(ALARM).not.toMatch(/recordOpsAlert\(/);
  });
});
