import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

// @ts-expect-error - .mjs utilities ship without type declarations
import { selectBrowserGroups, specsForGroups } from "../../scripts/browser-groups.mjs";

const FILES = [
  "components/before-today-card.tsx",
  "components/last-treatment-memory-card.tsx",
  "components/appointment-prep-memory-card.tsx",
] as const;

const read = (p: string) => readFileSync(p, "utf8");

const strip = (src: string) =>
  src
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");

const code = (p: string) => strip(read(p));

function boxes(src: string): number[] {
  let depth = 0;
  const out: number[] = [];
  for (const line of src.split("\n")) {
    if (/\brounded(-[a-z]+)?\b[^"]*\bborder\b/.test(line)) out.push(depth);
    depth +=
      (line.match(/<(section|div|ul|li)\b/g) ?? []).length -
      (line.match(/<\/(section|div|ul|li)>/g) ?? []).length;
  }
  return out;
}

describe("UI-06: one label vocabulary across the memory family", () => {
  it("no file declares its own SectionLabel any more", () => {
    for (const f of FILES) {
      expect(code(f), `${f} still declares a private label`).not.toMatch(
        /function SectionLabel\s*\(/,
      );
      expect(code(f), `${f} must import the primitive`).toContain(
        'from "@/components/ui/section-label"',
      );
    }
  });

  it("the blue callout uses the shared label, not a fourth spelling", () => {
    for (const f of FILES) {
      const src = code(f);
      expect(src).not.toMatch(
        /text-xs font-semibold uppercase tracking-wider text-blue-800/,
      );
    }
    const withCallout = FILES.filter((f) => code(f).includes("text-blue-800"));
    expect(withCallout.length).toBeGreaterThan(0);
    for (const f of withCallout) {
      expect(code(f), `${f} tints via the primitive`).toMatch(
        /<SectionLabel[^>]*tone="inherit"[^>]*className="text-blue-800/s,
      );
    }
  });
});

describe("UI-06: one neutral surface vocabulary", () => {
  it("neutral borders are tokens, so no dark: pair is hand-maintained", () => {
    for (const f of FILES) {
      const src = code(f);
      expect(src, `${f} must not hand-roll a neutral border`).not.toMatch(
        /\bborder-neutral-(200|300)\b/,
      );
      expect(src, `${f} must not pair it by hand`).not.toMatch(
        /dark:border-neutral-(700|800)\b/,
      );
    }
  });

  it("the outer card and chip use the token, not a literal shade", () => {
    for (const f of FILES) {
      const src = code(f);
      if (src.includes("rounded-lg border")) {
        expect(src, `${f} outer card`).toMatch(/rounded-lg border border-line/);
      }
      if (src.includes("rounded-full border")) {
        expect(src, `${f} chip`).toMatch(/rounded-full border border-line/);
      }
    }
  });
});

describe("UI-06: the nesting is gone and scanning is preserved", () => {
  it("no boxed container sits deeper than JSX depth 3", () => {
    for (const f of FILES) {
      const depths = boxes(code(f));
      const deepest = depths.length ? Math.max(...depths) : 0;
      expect(deepest, `${f} has a box at depth ${deepest}`).toBeLessThanOrEqual(3);
    }
  });

  it("flattened rows keep a divider — flattening must not cost scanning", () => {
    for (const f of FILES) {
      const src = code(f);
      if (/className="py-2\.5( first:pt-1)?"/.test(src)) {
        expect(src, `${f} flattened rows need a divider`).toMatch(
          /divide-y divide-line/,
        );
      }
    }
  });
});

describe("UI-06: no dependency, no client boundary, no motion", () => {
  it("adds no dependency and no client boundary", () => {
    for (const f of FILES) {
      expect(code(f), `${f} must stay a server component`).not.toMatch(
        /^\s*["']use client["']/m,
      );
    }
    const pkg = JSON.parse(read("package.json")) as { dependencies: Record<string, string> };
    for (const banned of ["framer-motion", "motion", "lucide-react", "clsx", "tailwind-merge"]) {
      expect(Object.keys(pkg.dependencies)).not.toContain(banned);
    }
  });

  it("adds NO motion — the gate rejected every candidate", () => {
    for (const f of FILES) {
      const src = code(f);
      expect(src, `${f} must not gain a transition`).not.toMatch(/\btransition-/);
      expect(src, `${f} must not gain an animation`).not.toMatch(/\banimate-/);
    }
  });
});

describe("UI-06: the planner actually selects this spec for its own subjects", () => {
  const SPEC = "ui06-dashboard-chrome.spec.ts";

  const selection = (files: string[]) => {
    const r = selectBrowserGroups(files);
    const specs = specsForGroups(r.groups);
    return {
      groups: r.groups as string[],
      extended: specs === null,
      runsSpec: specs === null ? true : specs.includes(SPEC),
    };
  };

  it("CASE 1 — a change to the prep card alone selects this spec, targeted", () => {
    const s = selection(["components/appointment-prep-memory-card.tsx"]);
    expect(s.extended, "must be TARGETED, not the extended fallback").toBe(false);
    expect(s.groups, `groups were ${JSON.stringify(s.groups)}`).toContain("sessions");
    expect(s.runsSpec).toBe(true);
  });

  it("CASE 2 — an unrelated component does not select it via THIS rule", () => {
    const s = selection(["components/client-tags-card.tsx"]);
    expect(s.groups).toEqual(["__extended__"]);

    const actions = selection(["app/(app)/dashboard/prep-memory-read.ts"]);
    expect(
      actions.groups,
      "a loose /prep-memory/ pattern would have NARROWED this file from extended to one group",
    ).toEqual(["__extended__"]);
  });

  it("CASE 3 — the siblings this spec also proves still behave as before", () => {
    const last = selection(["components/last-treatment-memory-card.tsx"]);
    expect(last.extended).toBe(false);
    expect(last.groups).toContain("sessions");
    expect(last.runsSpec).toBe(true);

    const before = selection(["components/before-today-card.tsx"]);
    expect(before.groups).toEqual(["__extended__"]);
    expect(before.runsSpec, "reached via the fail-safe, not via targeting").toBe(true);
  });

  it("CASE 4 — targeting is real, not the extended fallback in disguise", () => {
    const s = selection(["components/appointment-prep-memory-card.tsx"]);
    expect(s.groups).not.toContain("__extended__");
    expect(s.extended).toBe(false);

    const docs = selection(["docs/00_PRODUCT_OVERVIEW.md"]);
    expect(docs.groups).toEqual([]);
    expect(docs.runsSpec).toBe(false);
  });

  it("NEGATIVE CONTROL — the new pattern is what does the work", () => {
    const nearMiss = selection(["components/appointment-prep-memo-card.tsx"]);
    expect(nearMiss.groups).toContain("booking");
    expect(
      nearMiss.groups,
      "without the new pattern the prep card reached booking only — the bug",
    ).not.toContain("sessions");
    expect(nearMiss.runsSpec, "and so the UI-06 spec would not run").toBe(false);

    const real = selection(["components/appointment-prep-memory-card.tsx"]);
    expect(real.groups).toContain("sessions");
    expect(real.runsSpec).toBe(true);
  });
});
