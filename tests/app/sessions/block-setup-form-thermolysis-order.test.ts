import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const FORM_PATH = path.resolve(
  __dirname,
  "../../../app/(app)/clients/[id]/sessions/[sessionId]/block-setup-form.tsx",
);
const SOURCE = readFileSync(FORM_PATH, "utf8");

function findOrThrow(haystack: string, needle: string, label: string): number {
  const idx = haystack.indexOf(needle);
  if (idx === -1) throw new Error(`Expected to find '${needle}' (${label})`);
  return idx;
}

describe("thermolysis input order in block-setup-form.tsx", () => {
  const thermoOpenIdx = SOURCE.indexOf("const thermoSection =");
  const galvOpenIdx = SOURCE.indexOf("const galvSection =");
  if (thermoOpenIdx === -1 || galvOpenIdx === -1) {
    throw new Error(
      "Could not isolate the thermolysis section (thermoSection/galvSection const missing).",
    );
  }
  if (galvOpenIdx <= thermoOpenIdx) {
    throw new Error(
      "Expected galvSection to be defined AFTER thermoSection in source order.",
    );
  }
  const thermoBlock = SOURCE.slice(thermoOpenIdx, galvOpenIdx);

  it("renders the Thermolysis duration label BEFORE the Thermolysis intensity label", () => {
    const durationIdx = findOrThrow(
      thermoBlock,
      "Thermolysis duration",
      "duration label",
    );
    const intensityIdx = findOrThrow(
      thermoBlock,
      "Thermolysis intensity",
      "intensity label",
    );
    expect(durationIdx).toBeLessThan(intensityIdx);
  });

  it("the rendered inputs bind to the unchanged persisted field names", () => {
    expect(thermoBlock).toMatch(/value=\{draft\.thermolysisDurationSeconds\}/);
    expect(thermoBlock).toMatch(/value=\{draft\.thermolysisIntensityPercent\}/);
    expect(thermoBlock).toMatch(
      /update\("thermolysisDurationSeconds",/,
    );
    expect(thermoBlock).toMatch(
      /update\("thermolysisIntensityPercent",/,
    );
  });
});

describe("pulse count renders AFTER the thermolysis readings (Duration -> Intensity -> Pulse count)", () => {
  it("Thermolysis pulse count label appears after the second thermolysis input", () => {
    const formDurationIdx = SOURCE.indexOf("Thermolysis duration (s)");
    const formIntensityIdx = SOURCE.indexOf("Thermolysis intensity %");
    const pulseIdx = SOURCE.indexOf(">Thermolysis pulse count<");
    expect(formDurationIdx).toBeGreaterThan(-1);
    expect(formIntensityIdx).toBeGreaterThan(-1);
    expect(pulseIdx).toBeGreaterThan(-1);
    expect(formDurationIdx).toBeLessThan(formIntensityIdx);
    expect(formIntensityIdx).toBeLessThan(pulseIdx);
    expect(SOURCE.indexOf(">Pulse count<")).toBe(-1);
  });

  it("Thermolysis pulse count is a thermolysis concept (renders inside the thermolysis section, thermo/blend only)", () => {
    const thermoOpenIdx = SOURCE.indexOf("const thermoSection =");
    const galvOpenIdx = SOURCE.indexOf("const galvSection =");
    expect(thermoOpenIdx).toBeGreaterThan(-1);
    expect(galvOpenIdx).toBeGreaterThan(thermoOpenIdx);
    const thermoBlock = SOURCE.slice(thermoOpenIdx, galvOpenIdx);
    expect(thermoBlock).toMatch(
      /mode === "thermo" \|\| mode === "blend"|modeSections\.showThermo/,
    );
    const MODE_SECTIONS = readFileSync(
      path.resolve(__dirname, "../../../lib/sessions/mode-sections.ts"),
      "utf8",
    );
    expect(MODE_SECTIONS).toMatch(/showThermo:\s*m === "thermo" \|\| m === "blend"/);
    expect(thermoBlock).toMatch(/>Thermolysis pulse count</);
    const galvBlock = SOURCE.slice(
      galvOpenIdx,
      SOURCE.indexOf("\n  return (", galvOpenIdx),
    );
    expect(galvBlock).not.toMatch(/pulse count/i);
    expect(SOURCE).not.toMatch(/\{mode !== "galv" && \(/);
  });
});

describe("galvanic input order (preserved, not changed by PR #162)", () => {
  const galvOpenIdx = SOURCE.indexOf("const galvSection =");
  if (galvOpenIdx === -1) {
    throw new Error("Could not isolate the galvSection const.");
  }
  const renderIdx = SOURCE.indexOf("\n  return (", galvOpenIdx);
  if (renderIdx === -1) {
    throw new Error("Could not find the component return after galvSection.");
  }
  const galvBlock = SOURCE.slice(galvOpenIdx, renderIdx);

  it("Galvanic duration (s) appears before Galvanic intensity %", () => {
    const durationIdx = galvBlock.indexOf("Galvanic duration");
    const intensityIdx = galvBlock.indexOf("Galvanic intensity");
    expect(durationIdx).toBeGreaterThan(-1);
    expect(intensityIdx).toBeGreaterThan(-1);
    expect(durationIdx).toBeLessThan(intensityIdx);
  });
});

describe("persisted field names are unchanged by PR #162", () => {
  it("block-actions.ts still writes thermolysis_duration_seconds + thermolysis_intensity_percent + pulse_count", () => {
    const actions = readFileSync(
      path.resolve(
        __dirname,
        "../../../app/(app)/clients/[id]/sessions/[sessionId]/block-actions.ts",
      ),
      "utf8",
    );
    expect(actions).toMatch(/thermolysis_duration_seconds/);
    expect(actions).toMatch(/thermolysis_intensity_percent/);
    expect(actions).toMatch(/pulse_count/);
  });
});
