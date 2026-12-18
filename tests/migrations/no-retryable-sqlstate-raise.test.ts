import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { migrationFiles } from "./helpers/migration-state";

// HON-308. PostgREST before v16 retries an RPC that fails with 40001 (serialization_failure) or 40P01 (deadlock_detected)
// with no limit, so a refusal a function raises deliberately under either code never reaches the caller: the request hangs
// until it is cut off. A stale save is refused with HN409 ("changed elsewhere, refresh and retry"), never a retryable code.
// The files below raised one before this guard. 0216 and 0238 keep theirs on purpose (a read race the retry resolves, and a
// command with no caller); the others are superseded by 0553. Applied files are frozen, so the list never grows.
const stripSqlComments = (sql: string) => sql.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--[^\n]*/g, "");
const DIR = path.resolve(__dirname, "../../supabase/migrations");
const FROZEN = new Set([
  "0161_service_order_and_colors.sql",
  "0216_receptionist_membership_foundation.sql",
  "0238_stripe_account_country_alert.sql",
  "0357_cancellation_fee_tiers.sql",
  "0398_studio_portal_presentations.sql",
  "0408_portal_redesign_default.sql",
]);

export const RETRYABLE_RAISE =
  /\berrcode\s*=\s*'(?:40001|40p01|serialization_failure|deadlock_detected)'|\braise\s+(?:exception\s+)?(?:sqlstate\s+'(?:40001|40p01)'|serialization_failure\b|deadlock_detected\b)/i;

describe("no migration raises a code PostgREST retries forever", () => {
  it("matches every way PL/pgSQL can raise 40001 or 40P01, and ignores comments and other codes", () => {
    for (const sql of [
      "raise exception 'x' using errcode = '40001';",
      "raise exception using errcode='40P01', message = 'x';",
      "raise exception 'x' using errcode = 'serialization_failure';",
      "RAISE EXCEPTION 'x' USING ERRCODE = 'DEADLOCK_DETECTED';",
      "raise sqlstate '40001';",
      "raise serialization_failure;",
    ]) expect(RETRYABLE_RAISE.test(stripSqlComments(sql)), sql).toBe(true);
    for (const sql of [
      "raise exception 'x' using errcode = 'HN409';",
      "-- raise exception 'x' using errcode = '40001';",
      "exception when serialization_failure then return;",
    ]) expect(RETRYABLE_RAISE.test(stripSqlComments(sql)), sql).toBe(false);
  });

  it("no migration outside the frozen list raises one", () => {
    const offenders = migrationFiles()
      .filter((f) => !FROZEN.has(f))
      .filter((f) => RETRYABLE_RAISE.test(stripSqlComments(readFileSync(path.join(DIR, f), "utf8"))));
    expect(offenders).toEqual([]);
  });

  it("every frozen file still exists and still raises one, so the list cannot hide a later file", () => {
    const files = new Set(migrationFiles());
    for (const f of FROZEN) {
      expect(files.has(f), f).toBe(true);
      expect(RETRYABLE_RAISE.test(stripSqlComments(readFileSync(path.join(DIR, f), "utf8"))), f).toBe(true);
    }
  });
});
