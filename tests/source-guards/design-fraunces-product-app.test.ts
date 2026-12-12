import { describe, expect, it } from "vitest";
import { countMatches, ratchetFaults, readSources, type SourceFile } from "./design-guard-scan";

// DESIGN.md PRODUCT AUTHORITY item 1: whether the authenticated product app
// (app/(app)/**) adopts Fraunces is undecided, so no agent introduces it.
// Marketing, booking and portal surfaces keep their own typography and are out
// of scope. Comments are ignored: a file may explain why it does NOT use it.

const FRAUNCES = /fraunces/gi;

const FIX =
  "Do not adopt Fraunces in the authenticated app; it is PRODUCT AUTHORITY REQUIRED (DESIGN.md item 1). Use the app's Inter type scale.";

/**
 * Fraunces uses present when this guard landed. SHRINK-ONLY. Removing this one
 * is itself a product decision (item 1), so it is recorded rather than fixed.
 */
const ALLOWLIST: Record<string, number> = {
  "app/(app)/dashboard/onboarding/OnboardingWizard.tsx": 1,
};

function frauncesFaults(files: readonly SourceFile[], allowed: Record<string, number>): string[] {
  return ratchetFaults(countMatches(files, FRAUNCES), allowed, FIX);
}

describe("the authenticated app does not adopt Fraunces (DESIGN.md PRODUCT AUTHORITY item 1)", () => {
  const files = readSources(["app/(app)"]);

  it("scans the real tree", () => {
    expect(files.length).toBeGreaterThan(250);
  });

  it("no Fraunces beyond the shrink-only allowlist", () => {
    expect(frauncesFaults(files, ALLOWLIST)).toEqual([]);
  });

  it("reports every spelling, ignores comments, and catches a stale allowlist entry", () => {
    const fixture: SourceFile[] = [
      ["app/(app)/a.tsx", `<h1 className="font-[var(--font-fraunces)]">{/* Fraunces drift removed */}</h1>`],
      ["app/(app)/b.tsx", `// Fraunces was here\nconst f = "font-fraunces"; const g = "Fraunces, serif";`],
      ["app/(app)/c.css", `/* Fraunces */ .h { font-family: var(--font-fraunces); }`],
      ["app/(app)/d.tsx", `// the only Fraunces heading in the section, removed`],
    ];
    expect(frauncesFaults(fixture, { "app/(app)/d.tsx": 1 })).toEqual([
      `app/(app)/a.tsx: 1 occurrence(s), allowlist permits 0. ${FIX}`,
      `app/(app)/b.tsx: 2 occurrence(s), allowlist permits 0. ${FIX}`,
      `app/(app)/c.css: 1 occurrence(s), allowlist permits 0. ${FIX}`,
      "app/(app)/d.tsx: allowlist permits 1 but 0 remain. Lower or remove this allowlist entry; it only shrinks.",
    ]);
  });
});
