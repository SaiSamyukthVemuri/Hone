import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const ACTIONS_PATH = path.resolve(
  __dirname,
  "../../../../app/(app)/settings/profile/actions.ts",
);
const ACTIONS = readFileSync(ACTIONS_PATH, "utf8");

describe("rotateCalendarFeedTokenAction: uses the shared hash helper", () => {
  it("computes the hash via the shared helper", () => {
    expect(ACTIONS).toMatch(
      /const tokenHash = hashCalendarFeedToken\(token\);/,
    );
  });
});

describe("rotateCalendarFeedTokenAction: writes ONLY the hash (phase 2 / 0116)", () => {
  it("only the HASH crosses into the database, never the raw token", () => {
    expect(ACTIONS).toMatch(/p_token_hash: tokenHash/);
    expect(ACTIONS).not.toMatch(/calendar_feed_token: token,/);
    expect(ACTIONS).not.toMatch(/p_token_hash: token\b/);
  });

  it("scopes the write to the calling practitioner — now in the DATABASE", () => {
    expect(ACTIONS).toMatch(/set_own_calendar_feed_token_hash/);
    expect(ACTIONS).toMatch(/p_studio_id: studio\.id/);
    expect(ACTIONS).not.toMatch(/\.eq\("id", practitioner\.id\)/);
    expect(ACTIONS).not.toMatch(/p_practitioner_id/);
  });

  it("returns the raw token to the caller so the UI can render the URL once", () => {
    expect(ACTIONS).toMatch(
      /return \{ ok: true, token \};/,
    );
  });

  it("does NOT return the hash to the caller", () => {
    expect(ACTIONS).toMatch(
      /export type CalendarFeedResult\s*=\s*\|\s*\{ ok: true; token: string \}/,
    );
    const successReturns =
      ACTIONS.match(/return \{ ok: true,[^}]+\};/g) ?? [];
    expect(successReturns.length).toBeGreaterThanOrEqual(1);
    for (const r of successReturns) {
      expect(r).not.toMatch(/tokenHash/);
      expect(r).not.toMatch(/calendar_feed_token_hash/);
    }
  });
});

describe("clearCalendarFeedTokenAction: nulls ONLY the hash (phase 2 / 0116)", () => {
  it("nulls calendar_feed_token_hash and NOT the raw column", () => {
    expect(ACTIONS).toMatch(/p_token_hash: null/);
    expect(ACTIONS).not.toMatch(/calendar_feed_token: null,/);
  });
});
