import { describe, expect, it } from "vitest";
import { countMatches, ratchetFaults, readSources, type SourceFile } from "./design-guard-scan";

// DESIGN.md LAW 14 / contract 8: interaction timing is decided once, in the
// `--hone-duration-*` scale in app/globals.css. A Tailwind duration class in
// app/ or components/ must reference that scale —
// `duration-[var(--hone-duration-ui)]` or `duration-(--hone-duration-ui)` —
// never a literal (`duration-200`, `duration-[150ms]`). The token declarations
// themselves (`--hone-duration-ui: 180ms`) cannot match this pattern.

const LITERAL_DURATION =
  /(?<![\w-])duration-(?!\[var\(--hone-duration-[a-z]+\)\]|\(--hone-duration-[a-z]+\))(?:\d+|\[[^\]\s]*\]|\([^)\s]*\))/g;

const FIX =
  "Use duration-[var(--hone-duration-press|ui|overlay)] instead of a literal duration (DESIGN.md LAW 14, contract 8).";

/**
 * Literal durations present when this guard landed. SHRINK-ONLY: lower or
 * delete an entry when its file moves to a token; never raise or add one.
 */
const ALLOWLIST: Record<string, number> = {
  // Marketing menu close fade, measured at 200ms (HON-124 / HON-109).
  "app/_components/marketing/MobileNav.tsx": 1,
};

function durationFaults(files: readonly SourceFile[], allowed: Record<string, number>): string[] {
  return ratchetFaults(countMatches(files, LITERAL_DURATION), allowed, FIX);
}

describe("motion timing uses the --hone-duration-* scale (DESIGN.md LAW 14)", () => {
  const files = readSources(["app", "components"]);

  it("scans the real tree", () => {
    expect(files.length).toBeGreaterThan(500);
    expect(files.some(([f]) => f === "app/globals.css")).toBe(true);
  });

  it("no literal Tailwind duration beyond the shrink-only allowlist", () => {
    expect(durationFaults(files, ALLOWLIST)).toEqual([]);
  });

  it("reports literals, accepts the token forms, and catches a stale allowlist entry", () => {
    const fixture: SourceFile[] = [
      ["components/ok.tsx", `<a className="transition-colors duration-[var(--hone-duration-ui)] duration-(--hone-duration-press)" />`],
      ["components/bad.tsx", `const c = \`fade \${open ? "" : "duration-200"} duration-[150ms]\`; // duration-999 in a comment`],
      ["app/x.css", `.a { --hone-duration-ui: 180ms; @apply duration-300; } /* duration-75 */`],
    ];
    expect(durationFaults(fixture, { "app/gone.tsx": 1 })).toEqual([
      "app/gone.tsx: allowlist permits 1 but 0 remain. Lower or remove this allowlist entry; it only shrinks.",
      `app/x.css: 1 occurrence(s), allowlist permits 0. ${FIX}`,
      `components/bad.tsx: 2 occurrence(s), allowlist permits 0. ${FIX}`,
    ]);
  });
});
