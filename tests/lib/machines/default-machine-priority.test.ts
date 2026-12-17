import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { newAreaPreselect, type Preselect } from "@/lib/machines/preselect";
import { autoSelectHeld } from "@/lib/machines/pending-setup";

const CONNECTED = readFileSync("components/machines/machine-first-setup-connected.tsx", "utf8");
const ACTIONS = readFileSync("app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions.ts", "utf8");

const studioDefault: Preselect = { kind: "native", deviceId: "unit-default" };
const sole: Preselect = { kind: "native", deviceId: "unit-sole" };
const empty = { mode: "", apilusModality: "", energyLevel: "", machineFrequency: "", thermolysisIntensityPercent: "", thermolysisDurationSeconds: "", galvanicMa: "", galvanicDurationSeconds: "", unitsOfLye: "" };

describe("new treatment area: Sam's machine priority (HON-129, 17 Dec)", () => {
  it("the studio default comes before the sole eligible machine, then manual", () => {
    expect(newAreaPreselect(studioDefault, sole)).toEqual(studioDefault);
    expect(newAreaPreselect(null, sole)).toEqual(sole);
    expect(newAreaPreselect(null, null)).toBeNull();
  });

  it("a practitioner's default FREQUENCY is not a machine: it never chooses one and never holds the preselect", () => {
    const prefilled = { ...empty, machineFrequency: "13.56 MHz" };
    expect(autoSelectHeld(prefilled, "13.56 MHz", null)).toBe(false);
    expect(newAreaPreselect(studioDefault, sole)).toEqual(studioDefault);
    expect(newAreaPreselect(null, sole)).toEqual(sole);
    expect(newAreaPreselect(null, null)).toBeNull();
    expect(CONNECTED).not.toMatch(/[Ff]requency/);
  });

  it("the sole-machine preselect applies in both chart views, through the one priority helper", () => {
    expect(CONNECTED).toContain("newAreaPreselect(");
    expect(CONNECTED).not.toMatch(/isNewView \? preselectOnlyChoice/);
  });

  it("carry-forward reads this session's areas only; an earlier visit's machine no longer outranks the defaults", () => {
    expect(ACTIONS).toContain("last: await readClientLastMachine(input.clientId, { sessionId: input.sessionId }),");
  });
});
