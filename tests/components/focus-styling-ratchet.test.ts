import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

// DESIGN.md LAW 6 (contract row 9): focus indicators use `focus-visible:`, never a
// bare `focus:` variant, and hide the outline with `outline-hidden`, never
// `outline-none` (Tailwind v4's hard removal, which leaves no forced-colors
// fallback). `tests/components/ui-foundations.test.ts` holds components/ui at zero.
// Everywhere else the debt is large, so this is a SHRINK-ONLY ratchet: no file may
// gain a site, no new file may add one, and a file that loses sites must lower its
// recorded count so the debt cannot grow back.
//
// Regenerate the baseline after fixing sites:
//   FOCUS_RATCHET_WRITE=1 npx vitest run tests/components/focus-styling-ratchet.test.ts

const ROOT = path.resolve(__dirname, "../..");
const BASELINE = path.join(__dirname, "fixtures/focus-styling-ratchet.json");
const SCAN = ["app", "components"];
const EXEMPT_DIR = "components/ui/"; // held at zero by ui-foundations.test.ts

// A class token starts after whitespace, a quote, a backtick, `{` or `(`, and may
// carry variant prefixes (`md:`, `hover:`). `focus:` must be the whole variant name,
// so `focus-visible:` and `group-focus:` do not count.
const OUTLINE_NONE = /(?<=^|[\s"'`{(])(?:[\w[\]&-]+:)*outline-none(?![\w-])/gm;
const BARE_FOCUS = /(?<=^|[\s"'`{(])(?:[\w[\]&-]+:)*focus:[^\s"'`]+/gm;

type Counts = Record<string, { outlineNone: number; bareFocus: number }>;

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(path.join(ROOT, dir))) {
    const rel = `${dir}/${name}`;
    if (statSync(path.join(ROOT, rel)).isDirectory()) out.push(...sourceFiles(rel));
    else if (/\.(tsx?|jsx?)$/.test(name)) out.push(rel);
  }
  return out;
}

export function countSites(src: string): { outlineNone: number; bareFocus: number } {
  return {
    outlineNone: (src.match(OUTLINE_NONE) ?? []).length,
    bareFocus: (src.match(BARE_FOCUS) ?? []).length,
  };
}

function currentCounts(): Counts {
  const counts: Counts = {};
  for (const file of SCAN.flatMap(sourceFiles).sort()) {
    if (file.startsWith(EXEMPT_DIR)) continue;
    const c = countSites(readFileSync(path.join(ROOT, file), "utf8"));
    if (c.outlineNone + c.bareFocus > 0) counts[file] = c;
  }
  return counts;
}

/** Every way `now` differs from `recorded`; empty means the ratchet holds exactly. */
export function ratchetProblems(recorded: Counts, now: Counts): string[] {
  const problems: string[] = [];
  for (const file of Object.keys({ ...recorded, ...now }).sort()) {
    const was = recorded[file] ?? { outlineNone: 0, bareFocus: 0 };
    const is = now[file] ?? { outlineNone: 0, bareFocus: 0 };
    for (const key of ["outlineNone", "bareFocus"] as const) {
      const label = key === "outlineNone" ? "outline-none" : "bare focus:";
      if (is[key] > was[key]) {
        problems.push(`${file}: ${label} rose ${was[key]} -> ${is[key]}; use focus-visible: and outline-hidden (DESIGN.md LAW 6)`);
      } else if (is[key] < was[key]) {
        problems.push(`${file}: ${label} fell ${was[key]} -> ${is[key]}; lower the baseline (FOCUS_RATCHET_WRITE=1)`);
      }
    }
  }
  return problems;
}

describe("focus styling ratchet (DESIGN.md LAW 6) outside components/ui", () => {
  it("matches the recorded per-file counts: none rose, none fell without the baseline being lowered", () => {
    const now = currentCounts();
    if (process.env.FOCUS_RATCHET_WRITE === "1") {
      writeFileSync(BASELINE, `${JSON.stringify(now, null, 2)}\n`);
    }
    const recorded = JSON.parse(readFileSync(BASELINE, "utf8")) as Counts;
    expect(ratchetProblems(recorded, now)).toEqual([]);
  });

  it("counts the forbidden shapes and only those", () => {
    expect(countSites(`className="focus:outline-none focus:ring-2 md:focus:ring-1"`)).toEqual({
      outlineNone: 1,
      bareFocus: 3,
    });
    expect(
      countSites(`className="focus-visible:outline-hidden group-focus:ring focus-within:ring outline-none-ish"`),
    ).toEqual({ outlineNone: 0, bareFocus: 0 });
    expect(countSites("cn(`outline-none`, 'focus:ring')")).toEqual({ outlineNone: 1, bareFocus: 1 });
  });

  it("refuses a new site, a new file, and an unrecorded improvement", () => {
    const recorded: Counts = { "app/a.tsx": { outlineNone: 2, bareFocus: 1 } };
    expect(ratchetProblems(recorded, { "app/a.tsx": { outlineNone: 3, bareFocus: 1 } })).toHaveLength(1);
    expect(
      ratchetProblems(recorded, { ...recorded, "app/b.tsx": { outlineNone: 0, bareFocus: 1 } }),
    ).toEqual([expect.stringContaining("app/b.tsx: bare focus: rose 0 -> 1")]);
    expect(ratchetProblems(recorded, { "app/a.tsx": { outlineNone: 1, bareFocus: 1 } })).toEqual([
      expect.stringContaining("fell 2 -> 1; lower the baseline"),
    ]);
    expect(ratchetProblems(recorded, recorded)).toEqual([]);
  });
});
