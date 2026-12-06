import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { COMPOSED_DASHBOARD } from "./helpers/composed-dashboard";

const SRC = COMPOSED_DASHBOARD;
const CODE = SRC.replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, "")
  .replace(/^\s*\/\/.*$/gm, "");

describe("dashboard onboarding-v2 — default-OFF gating", () => {
  it("derives the gate with `=== true` (undefined flag is OFF) AND owner-only", () => {
    expect(CODE).toMatch(
      /const onboardingV2On\s*=\s*isOwner\s*&&\s*studio\.onboarding_v2_enabled\s*===\s*true/,
    );
    expect(CODE).not.toMatch(/onboarding_v2_enabled\s*!==\s*false/);
    expect(CODE).not.toMatch(/studio\.onboarding_v2_enabled\s*\)/);
  });

  it("runs onboarding signal/state queries ONLY inside the flag-on branch", () => {
    const guardIdx = CODE.indexOf("onboardingV2On");
    const signalsIdx = CODE.indexOf("getOnboardingSignals(");
    const rowIdx = CODE.indexOf("getOnboardingRow(");
    expect(signalsIdx).toBeGreaterThan(-1);
    expect(rowIdx).toBeGreaterThan(-1);
    expect(signalsIdx).toBeGreaterThan(guardIdx);
    expect(rowIdx).toBeGreaterThan(guardIdx);
    expect(CODE).toMatch(/const onboarding\s*=\s*onboardingV2On\s*\?/);
  });

  it("renders the wizard/card surface ONLY when onboarding is present", () => {
    expect(CODE).toMatch(/\{onboarding\s*&&\s*\(/);
    expect(CODE).toContain("<OnboardingSurface");
  });

  it("gates the legacy getting-started card behind !onboardingV2On", () => {
    expect(CODE).toMatch(/\{isOwner\s*&&\s*!onboardingV2On\s*&&\s*!setupComplete\s*&&/);
  });

  it("the completed-setup footer is GONE from both paths (Chloe D3)", () => {
    expect(CODE).not.toMatch(/\{!onboardingV2On\s*&&\s*setupComplete\s*&&/);
    expect(CODE).not.toMatch(/Setup complete\./);
    expect(CODE).toContain("<OnboardingSurface");
  });

  it("still computes the legacy getting-started signals (OFF path unchanged)", () => {
    expect(CODE).toContain("buildGettingStarted(");
    expect(CODE).toContain("getGettingStartedSignals(");
  });
});
