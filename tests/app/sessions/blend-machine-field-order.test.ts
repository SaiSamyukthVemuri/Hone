import { describe, expect, it } from "vitest";
import { join } from "node:path";
import {
  MACHINE_READING_ORDER,
  readingFieldOrder,
  type ReadingField,
} from "@/lib/sessions/reading-field-order";
function positions(src: string, fields: readonly ReadingField[], labels: Record<string, string>) {
  return fields.map((f) => {
    const needle = labels[f];
    const at = src.indexOf(needle);
    expect(at, `"${needle}" not found`).toBeGreaterThan(-1);
    return { field: f, at };
  });
}
function expectAscending(found: Array<{ field: string; at: number }>) {
  const order = found.map((f) => f.field);
  const sorted = [...found].sort((a, b) => a.at - b.at).map((f) => f.field);
  expect(sorted).toEqual(order);
}
describe("the canonical contract itself", () => {
  it("is the machine order Chloe asked for", () => {
    expect([...MACHINE_READING_ORDER]).toEqual([
      "energyLevel",
      "unitsOfLye",
      "galvanicDurationSeconds",
      "galvanicMa",
      "thermolysisDurationSeconds",
      "thermolysisIntensityPercent",
      "pulseCount",
      "pulseDelay",
    ]);
  });
  it("EL and UL are adjacent at the top, and the whole galvanic group precedes thermolysis", () => {
    const o = MACHINE_READING_ORDER;
    expect(o.indexOf("unitsOfLye")).toBe(o.indexOf("energyLevel") + 1);
    expect(o.indexOf("galvanicMa")).toBeLessThan(o.indexOf("thermolysisDurationSeconds"));
    expect(o.indexOf("galvanicDurationSeconds")).toBeLessThan(o.indexOf("galvanicMa"));
    expect(o.indexOf("thermolysisDurationSeconds")).toBeLessThan(
      o.indexOf("thermolysisIntensityPercent"),
    );
    expect(o.indexOf("thermolysisIntensityPercent")).toBeLessThan(o.indexOf("pulseCount"));
    expect(o.indexOf("pulseCount")).toBeLessThan(o.indexOf("pulseDelay"));
  });
  it("pure galvanic: units of lye → duration → mA, and NO thermolysis or energy level", () => {
    expect(readingFieldOrder("galv")).toEqual([
      "unitsOfLye",
      "galvanicDurationSeconds",
      "galvanicMa",
    ]);
  });
  it("pure thermolysis: EL → duration → intensity → pulse controls, and NO units of lye or galvanic", () => {
    expect(readingFieldOrder("thermo")).toEqual([
      "energyLevel",
      "thermolysisDurationSeconds",
      "thermolysisIntensityPercent",
      "pulseCount",
      "pulseDelay",
    ]);
  });
  it("blend shows everything, in machine order", () => {
    expect(readingFieldOrder("blend")).toEqual([...MACHINE_READING_ORDER]);
  });
  it("OmniBlend drops only thermolysis duration (that machine has none)", () => {
    const o = readingFieldOrder("blend", { omniblend: true });
    expect(o).not.toContain("thermolysisDurationSeconds");
    expect(o).toEqual([
      "energyLevel",
      "unitsOfLye",
      "galvanicDurationSeconds",
      "galvanicMa",
      "thermolysisIntensityPercent",
      "pulseCount",
      "pulseDelay",
    ]);
  });
});
describe("LEGACY, UNREACHABLE: LogElectrolysisEntryForm is not updated", () => {
  it("has no importer anywhere in app/, components/ or lib/ — it is dead code", () => {
    const roots = ["app", "components", "lib"];
    const { execSync } = require("node:child_process") as typeof import("node:child_process");
    const out = execSync(
      `grep -rl "log-electrolysis-entry-form\\|LogElectrolysisEntryForm" ${roots.join(" ")} || true`,
      { cwd: process.cwd(), encoding: "utf8" },
    )
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      // The file defining the component is not an importer of it.
      .filter((f) => f !== "components/log-electrolysis-entry-form.tsx");
    expect(out).toEqual([]);
  });
});
