import { describe, expect, it } from "vitest";
import { COMPOSED_DASHBOARD } from "./helpers/composed-dashboard";

// Flag-off contract for the onboarding-v2 dashboard integration (migration
// 0140). PRIME DIRECTIVE: while studios.onboarding_v2_enabled is not exactly
// true, the dashboard must render the legacy getting-started card, NO wizard,
// NO onboarding signal queries. This source-level
// contract (mirrors the capacity flag-off contract style) pins that gating so a
// later edit can't silently leak the v2 experience to every studio.

// PERF-01C: the secondary stack (To do, Birthdays, snapshot, setup cards) now
// renders from app/(app)/dashboard/secondary-stack.tsx behind a Suspense
// boundary, so the day's roster no longer waits on studio paperwork. These
// assertions are about what RENDERS and in what order, so they read the
// COMPOSED source (page with the child spliced in where it renders) rather
// than half the page. See tests/app/dashboard/helpers/composed-dashboard.ts.
const SRC = COMPOSED_DASHBOARD;
// Comment-strip so doc-comments can't satisfy or trip a grep.
const CODE = SRC.replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, "")
  .replace(/^\s*\/\/.*$/gm, "");

describe("dashboard onboarding-v2 — default-OFF gating", () => {
  it("derives the gate with `=== true` (undefined flag is OFF) AND owner-only", () => {
    expect(CODE).toMatch(
      /const onboardingV2On\s*=\s*isOwner\s*&&\s*studio\.onboarding_v2_enabled\s*===\s*true/,
    );
    // Never a loose truthiness / !== false check that would enable pre-migration rows.
    expect(CODE).not.toMatch(/onboarding_v2_enabled\s*!==\s*false/);
    expect(CODE).not.toMatch(/studio\.onboarding_v2_enabled\s*\)/);
  });

  it("runs onboarding signal/state queries ONLY inside the flag-on branch", () => {
    const branch = CODE.match(
      /const onboardingPromise = settleLater\(\s*onboardingV2On\s*\? \(async \(\) => \{([\s\S]*?)\}\)\(\)\s*: Promise\.resolve\(null\),\s*\);/,
    );
    expect(branch).not.toBeNull();
    for (const call of ["getOnboardingSignals(studio)", "getOnboardingRow(studio.id)"]) {
      expect(branch?.[1]).toContain(call);
      expect(CODE.split(call)).toHaveLength(2);
    }
    expect(CODE).toContain("const onboarding = await onboardingPromise;");
  });

  it("starts the legacy checklist only for owners with onboarding V2 off", () => {
    expect(CODE).toMatch(/const gettingStartedSignalsPromise = isOwner && !onboardingV2On\s*\? settleLater\(timed\("dashboard\.getting-started", \(\) => getGettingStartedSignals\(/);
    expect(CODE).toContain("gettingStartedSignals={gettingStartedSignalsPromise}");
    expect(CODE).toMatch(/\{stepsLeft && \(\s*<Link\s+href="\/getting-started"/);
  });

});
