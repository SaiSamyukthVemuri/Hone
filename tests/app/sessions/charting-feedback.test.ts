import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
function read(rel: string): string {
  return readFileSync(join(process.cwd(), rel), "utf8");
}
const FORM = read(
  "app/(app)/clients/[id]/sessions/[sessionId]/block-setup-form.tsx",
);
const ACTIONS =
  read("app/(app)/clients/[id]/sessions/[sessionId]/block-actions.ts") + read("lib/sessions/area-normalize.ts");
const RK = read("lib/record-keeping/queries.ts");
describe("item 1: numbing persistence", () => {
  it("the action validates + writes numbing_status", () => {
    expect(ACTIONS).toMatch(/numbingStatus/);
    expect(ACTIONS).toMatch(/numbing_status: numbing/);
    expect(ACTIONS).toMatch(/isNumbingStatus/);
  });
});
describe("item 3: probe-lot auto-populate + explicit confirm (Feature A)", () => {
  it("typing the lot un-confirms it + binds the value to the CURRENT probe", () => {
    expect(FORM).toMatch(/probeLotConfirmed: false/);
    expect(FORM).toMatch(/setLotOwnerProbeKey\(draft\.probeKey\);/);
    expect(FORM).not.toMatch(/lotEditedManually/);
    expect(FORM).toMatch(/update\("probeLotConfirmed", !draft\.probeLotConfirmed\)/);
  });
  it("the query is studio-scoped, same-probe, and excludes null/blank/deleted", () => {
    expect(RK).toMatch(/\.eq\("studio_id", studioId\)/);
    expect(RK).toMatch(/\.not\("probe_key", "is", null\)/);
    expect(RK).toMatch(/\.not\("probe_lot_number", "is", null\)/);
    expect(RK).toMatch(/\.is\("deleted_at", null\)/);
    expect(RK).toMatch(/\.order\("probe_lot_confirmed", \{ ascending: false \}\)/);
    expect(RK).toMatch(/\.order\("created_at", \{ ascending: false \}\)/);
  });
  it("the action only stores confirmed=true when a lot is present", () => {
    expect(ACTIONS).toMatch(/probe_lot_confirmed:\s*\n?\s*Boolean\(input\.probeLotConfirmed\)/);
  });
});
describe("item 5: OmniBlend reading layout", () => {
  it("switching to OmniBlend clears any typed thermolysis-duration (no hidden persisted reading)", () => {
    expect(FORM).toMatch(
      /next === "Omniblend"\s*\?\s*\{ thermolysisDurationSeconds: "" \}/,
    );
    expect(FORM).not.toMatch(/galvanicIntensityPercent: ""/);
  });
});
describe("item 6: tolerance is label-based, storage unchanged", () => {
  it("still stores the numeric tolerance_rating", () => {
    expect(FORM).toMatch(/toleranceRating: draft\.toleranceRating/);
  });
});
