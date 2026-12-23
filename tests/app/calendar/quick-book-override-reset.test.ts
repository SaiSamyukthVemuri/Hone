import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
const DRAWER = readFileSync(
  path.resolve(__dirname, "../../../app/(app)/calendar/QuickBookDrawer.tsx"),
  "utf8",
);
describe("override resets OFF for each booking attempt (not sticky)", () => {
  it("resets on drawer close (fresh draft) — override + confirm both off", () => {
    const closeBlock = DRAWER.slice(DRAWER.indexOf("if (!open) {"), DRAWER.indexOf("}, [open, firstServiceId]"));
    expect(closeBlock).toMatch(/setOverrideEnabled\(false\)/);
    expect(closeBlock).toMatch(/setOverrideConfirmed\(false\)/);
  });
  it("resets on a NEW bare-click slot (the else branch no longer leaks the prior override)", () => {
    expect(DRAWER).toMatch(/\} else \{\s*setOverrideDurationMinutes\(rebookDuration[^\n]*\n\s*setOverrideEnabled\(rebookDuration !== null\);\s*setOverrideConfirmed\(false\)/);
  });
  it("resets after a FAILED submit so it is not stuck on for the next attempt", () => {
    expect(DRAWER).toMatch(
      /if \(!r\.ok\) \{\s*setError\(r\.error\);\s*setOverrideEnabled\(false\);\s*setOverrideConfirmed\(false\);/,
    );
  });
  it("successful submit closes the drawer → the close reset clears override", () => {
    expect(DRAWER).toMatch(/router\.refresh\(\);\s*\n\s*onClose\(\);/);
  });
  it("a drag still SOFT-enables override (that hint is per-attempt, resets on new draft)", () => {
    expect(DRAWER.match(/setOverrideEnabled\(true\)/g)?.length).toBe(1);
    expect(DRAWER).toMatch(/if \(dragMinutes && dragMinutes > 0\) \{[\s\S]*?setOverrideEnabled\(true\)/);
  });
});
describe("practitioner clicked time is preserved (never snapped to a different slot)", () => {
  it("the override time is seeded from the clicked draft time and submitted exactly", () => {
    expect(DRAWER).toMatch(/setOverrideLocalTime\(draft\.localTime\)/);
    expect(DRAWER).toMatch(/fd\.set\("local_date", draft!\.localDate\);\s*fd\.set\("local_time", overrideLocalTime\);/);
    expect(DRAWER).not.toMatch(/utcInstantFromLocal/);
  });
  it("smart scheduling only preselects an EXACT-match slot, never a different suggestion", () => {
    expect(DRAWER).toMatch(/futureSlots\.find\(\(s\) => s\.startLabel === targetHint\)/);
    expect(DRAWER).toMatch(/setPickedSlot\(exact \?\? null\)/);
  });
});
describe("booking outside availability requires an explicit override", () => {
  it("submit is blocked unless the override is confirmed", () => {
    expect(DRAWER).toMatch(/if \(!overrideTimeValid \|\| !overrideConfirmed\) return;/);
  });
  it("Save stays disabled until override time is valid AND confirmed", () => {
    expect(DRAWER).toMatch(/overrideTimeValid && overrideConfirmed/);
  });
});
