import { describe, expect, it } from "vitest";
import { readSources, codeOnly, type SourceFile } from "./design-guard-scan";

// DESIGN.md PRODUCT AUTHORITY item 9: animating `height` (and the
// `interpolate-size` / `::details-content` route to it) breaks the
// transform/opacity-only motion rule, and no exception has been granted.
// Covers CSS, inline style objects and Tailwind arbitrary classes. When an
// exception is granted, record it in DESIGN.md and narrow this guard to it.

const FORBIDDEN: ReadonlyArray<readonly [label: string, pattern: RegExp]> = [
  ["transition on height", /(?<![\w-])transition(?:-property|Property)?\s*:\s*[^;{}]{0,80}?(?<![\w-])height\b/i],
  ["transition-[height] class", /(?<![\w-])transition-\[[^\]\s]*(?<![\w-])height/i],
  ["interpolate-size", /interpolate-size|interpolateSize/i],
  ["::details-content", /details-content/i],
];

const FIX =
  "Animate transform/opacity instead, or get the <details> exception in DESIGN.md PRODUCT AUTHORITY item 9 granted first.";

function heightTransitionFaults(files: readonly SourceFile[]): string[] {
  const faults: string[] = [];
  for (const [file, text] of files) {
    const candidates = FORBIDDEN.filter(([, pattern]) => pattern.test(text));
    if (candidates.length === 0) continue; // cheap pre-filter; comments are stripped only for candidates
    const code = codeOnly(file, text);
    for (const [label, pattern] of candidates) {
      if (pattern.test(code)) faults.push(`${file}: ${label}. ${FIX}`);
    }
  }
  return faults;
}

describe("no height transitions without an exception (DESIGN.md PRODUCT AUTHORITY item 9)", () => {
  const files = readSources(["app", "components", "lib"]);

  it("scans the real tree, CSS included", () => {
    expect(files.length).toBeGreaterThan(1000);
    expect(files.filter(([f]) => f.endsWith(".css")).length).toBeGreaterThan(0);
  });

  it("nothing animates height", () => {
    expect(heightTransitionFaults(files)).toEqual([]);
  });

  it("reports each forbidden form and leaves max-height / opacity alone", () => {
    const fixture: SourceFile[] = [
      ["app/a.css", `details { interpolate-size: allow-keywords; } details::details-content { transition: height 180ms; }`],
      ["components/b.tsx", `<div className="transition-[height] duration-[var(--hone-duration-ui)]" style={{ transitionProperty: "height" }} />`],
      ["components/ok.tsx", `<div style={{ transition: "opacity 120ms, max-height 0s" }} className="max-h-40" />`],
      ["app/ok.css", `/* transition: height is forbidden */ .x { transition: opacity 120ms; line-height: 1.2; }`],
    ];
    expect(heightTransitionFaults(fixture)).toEqual([
      `app/a.css: transition on height. ${FIX}`,
      `app/a.css: interpolate-size. ${FIX}`,
      `app/a.css: ::details-content. ${FIX}`,
      `components/b.tsx: transition on height. ${FIX}`,
      `components/b.tsx: transition-[height] class. ${FIX}`,
    ]);
  });
});
