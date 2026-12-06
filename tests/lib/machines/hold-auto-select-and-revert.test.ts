import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { legacySettingsEntered } from "@/lib/machines/pending-setup";
const blank = { mode: "", apilusModality: "", energyLevel: "", machineFrequency: "", thermolysisIntensityPercent: "", thermolysisDurationSeconds: "", galvanicMa: "", galvanicDurationSeconds: "", unitsOfLye: "" };
describe("legacySettingsEntered", () => {
  it("an untouched draft holds nothing, so the machine may be auto-selected", () => {
    expect(legacySettingsEntered(blank)).toBe(false);
    expect(legacySettingsEntered({ ...blank, energyLevel: "  " })).toBe(false);
  });
  it("every legacy field the native pick would clear counts when typed", () => {
    for (const k of Object.keys(blank)) {
      expect(legacySettingsEntered({ ...blank, [k]: "3" }), k).toBe(true);
    }
  });
});
const conn = readFileSync("components/machines/machine-first-setup-connected.tsx", "utf8");
describe("auto-resolution is held while legacy values are entered", () => {
  it("TRIPWIRE: the ctx fields that carry a device id are a CLOSED list, and each automatic one is read once, through the predicate", async () => {
    const { readFileSync } = await import("node:fs");
    const type = readFileSync("app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions.ts", "utf8");
    const body = type.slice(type.indexOf("export type MachineSetupContext = {"));
    const decl = body.slice(0, body.indexOf("\n};"));
    const fields = [...decl.matchAll(/^  (\w+)\??:/gm)].map((m) => m[1]).sort();
    expect(fields, "a new ctx field must be classified (automatic / button-only / no unit) before it is added").toEqual(
      [
        "clientLastMachine", "remembered", "rememberedUnavailable", "restoredSelection",
        "suggestedMachine", "multiplexRoute",
        "canManageMachines", "catalogue", "devices", "inventoryReason", "legacyMachine", "persistence", "priorSetup", "rolloutNotice",
        "priorSetupUnavailable", "recordedSetup", "recordedSetupUnavailable", "scope", "unitNames",
      ].sort(),
    );
    for (const f of ["clientLastMachine", "remembered", "rememberedUnavailable", "restoredSelection"]) {
      expect((conn.match(new RegExp(`ctx\\.${f}\\b`, "g")) ?? []).length, `ctx.${f} is read exactly once`).toBe(1);
    }
    expect(conn.match(/ctx\.suggestedMachine\b/g)?.length, "suggested is offered, never selected: the panel renders a button").toBe(1);
  });
  it("autoSelectHeld: entered work holds; a prefilled default does not; a PERSISTED frequency always does", async () => {
    const { autoSelectHeld } = await import("@/lib/machines/pending-setup");
    const empty = { mode: "", apilusModality: "", energyLevel: "", machineFrequency: "", thermolysisIntensityPercent: "", thermolysisDurationSeconds: "", galvanicMa: "", galvanicDurationSeconds: "", unitsOfLye: "" };
    expect(autoSelectHeld(empty, "13.56 MHz", null)).toBe(false);
    expect(autoSelectHeld({ ...empty, machineFrequency: "13.56 MHz" }, "13.56 MHz", null), "prefilled default, not persisted").toBe(false);
    expect(autoSelectHeld({ ...empty, machineFrequency: "13.56 MHz" }, "13.56 MHz", "13.56 MHz"), "persisted, equal to the default").toBe(true);
    expect(autoSelectHeld({ ...empty, machineFrequency: "27.12 MHz" }, "13.56 MHz", null), "typed, different from the default").toBe(true);
    expect(autoSelectHeld({ ...empty, galvanicMa: "5" }, null, null)).toBe(true);
  });
});
