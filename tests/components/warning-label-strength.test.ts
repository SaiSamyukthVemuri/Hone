import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// The labels that announce a caution, a pinned note, a consent answer, an
// overdue item or money still owed. A change of look may move them, but may not
// make them lighter, smaller or paler than this table. Raise a minimum freely;
// lowering one is a safety decision, not a style decision.

const read = (file: string) => readFileSync(path.resolve(__dirname, "../..", file), "utf8");
const CSS = read("app/globals.css").replace(/\/\*[\s\S]*?\*\//g, "");
const KEEPS_WEIGHT = new Set(
  [...(CSS.match(/:where\(([^)]*)\)\s*\{\s*font-synthesis-weight: auto;/)?.[1] ?? "").matchAll(/\.([\w-]+)/g)].map((m) => m[1]),
);
const CHART = "app/(app)/clients/[id]/sessions/[sessionId]";

/** Light-theme classes of the element that holds `words`, with those of the `levels - 1` elements opened before it. */
function classesOf(file: string, words: string, levels = 1): string[] {
  const source = read(file);
  const at = source.indexOf(words);
  expect(at, `"${words}" is still in ${file}`).toBeGreaterThan(-1);
  const strings = [...source.slice(0, at).matchAll(/class(?:Name)?="([^"]*)"/g)].slice(-levels);
  return strings.flatMap((m) => m[1].split(/\s+/)).filter((c) => !c.includes("dark:"));
}

function sizeOf(classes: string[]): number {
  const named: Record<string, number> = { "text-xs": 12, "text-sm": 14, "text-base": 16 };
  const sizes = classes.flatMap((c) => named[c] ?? c.match(/^text-\[(\d+)px\]$/)?.[1] ?? []).map(Number);
  return sizes.at(-1) ?? 0;
}

const DARK_TONE = /^text-(?:(?:rose|amber|red|blue)-(?:800|900|950)|warning-fg|danger-fg)$/;

type Label = { label: string; file: string; words: string; minPx: number; levels?: number };
const LABELS: Label[] = [
  { label: "Allergies", file: "components/clinical-caution-box.tsx", words: "{title}</h2>", minPx: 13 },
  { label: "Watch today", file: "components/appointment-prep-memory-card.tsx", words: "Watch today", minPx: 12 },
  { label: "Pinned notes, client page", file: "components/client-pinned-notes-card.tsx", words: "Pinned notes\n", minPx: 12 },
  { label: "Pinned notes, read only", file: "components/pinned-notes-readonly.tsx", words: "Pinned notes\n", minPx: 12 },
  { label: "Pinned notes, dashboard row", file: "app/(app)/dashboard/row-safety-lines.tsx", words: ">Pinned notes<", minPx: 12 },
  { label: "Pinned notes, chart", file: `${CHART}/page.tsx`, words: ">Pinned notes<", minPx: 14, levels: 2 },
  { label: "From last visit, for today", file: "app/(app)/dashboard/visit-actions.tsx", words: ">From last visit, for today<", minPx: 10 },
  { label: "Unassigned entries", file: `${CHART}/session-blocks-view.tsx`, words: "Unassigned entries", minPx: 14 },
  { label: "Overdue", file: "app/(app)/notifications/page.tsx", words: "Overdue\n", minPx: 10 },
];

describe("warning labels keep their strength", () => {
  it.each(LABELS)("$label", ({ file, words, minPx, levels }) => {
    const classes = classesOf(file, words, levels);
    expect(classes.some((c) => c === "font-semibold" || c === "font-bold"), "semibold or bold").toBe(true);
    expect(classes.some((c) => KEEPS_WEIGHT.has(c)), "its tone is in the keep-weight list of app/globals.css").toBe(true);
    expect(classes.some((c) => DARK_TONE.test(c)), "a dark warning tone").toBe(true);
    expect(sizeOf(classes)).toBeGreaterThanOrEqual(minPx);
  });

  it("a denied photo consent", () => {
    const denied = read("components/signed-consent-viewer.tsx").match(/record\.response === "denied"\s*\?\s*"(rounded[^"]*)"/)?.[1].split(/\s+/) ?? [];
    expect(denied).toEqual(expect.arrayContaining(["font-semibold", "border-amber-300", "bg-amber-50", "text-amber-900"]));
    expect(KEEPS_WEIGHT.has("text-amber-900")).toBe(true);
    expect(sizeOf(denied)).toBeGreaterThanOrEqual(12);
  });

  it("the Needs attention label, which also says Unpaid and Reaction / watch", () => {
    const badge = read("app/(app)/dashboard/needs-attention-panel.tsx").match(/const BADGE_CLASS =\s*"([^"]*)"/)?.[1].split(/\s+/) ?? [];
    expect(badge).toEqual(expect.arrayContaining(["border", "border-neutral-300", "font-medium", "text-neutral-700"]));
    expect(sizeOf(badge)).toBeGreaterThanOrEqual(11);
  });

  it("payment due and the visit state on the chart", () => {
    const css = read(`${CHART}/workspace.module.css`);
    for (const rule of [/^\.paymentDue h2 \{([^}]*)\}/m, /^\[data-charting-view="new"\] \.badge \{([^}]*)\}/m]) {
      const body = css.match(rule)?.[1] ?? "";
      expect(body).toMatch(/font-weight: [67]00;/);
      expect(body).toContain("font-synthesis-weight: auto;");
    }
  });
});
