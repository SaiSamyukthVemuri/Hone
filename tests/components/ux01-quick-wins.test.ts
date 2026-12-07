import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { dialogTabTarget } from "@/components/use-dialog-keyboard";

// UX-01 Quick Wins — the four repairs, pinned where a browser cannot look.
//
// The BEHAVIOURAL proof is e2e/ux01-quick-wins.spec.ts: computed contrast,
// rendered box heights, real Escape and real focus. This file pins the three
// things that proof is bad at — WHICH mechanism was used, whether the slice
// stayed inside its boundary, and the call sites a browser fixture would be
// disproportionately expensive to reach.

const ROOT = process.cwd();
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

// LINE comments before BLOCK comments: a `//` line containing `/*` otherwise
// leaves the block stripper eating to the next `*/`, removing real code and
// making every "does not contain" assertion vacuously true.
const codeOnly = (s: string) =>
  s
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .split("\n")
    .filter((l) => !/^\s*\/\//.test(l))
    .join("\n")
    .replace(/\/\*[\s\S]*?\*\//g, "");

const DASH = "app/(app)/dashboard/page.tsx";
const RECORDS = "app/(app)/records/page.tsx";
const LAYOUT = "app/(app)/layout.tsx";
const NAVLINK = "app/(app)/PrimaryNavLink.tsx";
const HOOK = "components/use-dialog-keyboard.ts";

describe("UX-01 QW4 · both postcare dialogs adopt ONE keyboard mechanism", () => {

  it("it does NOT weaken the server-safe primitive boundary", () => {
    // components/ui/ is the server-compatible set and has its own guard. This
    // is a client hook by necessity, so it lives beside use-return-focus.ts.
    expect(read(HOOK)).toContain('"use client"');
    expect(() => read("components/ui/use-dialog-keyboard.ts")).toThrow();
  });
});

describe("UX-01 QW3 · the flagship actions use the canonical Button", () => {

  it("the records control keeps its layout role", () => {
    // The logbook actions align to the trailing edge on wider screens and wrap on phones.
    expect(codeOnly(read(RECORDS))).toMatch(/sm:ml-auto[^>]*>[\s\S]*?Print \/ Export/);
  });
});

describe("UX-01 QW1 · the current day is not painted as disabled", () => {
  const code = codeOnly(read(DASH));

  it("the disabled token no longer dresses the current segment", () => {
    // The defect was one token serving two meanings. The genuinely disabled
    // arrows keep it — they ARE disabled and are contrast-exempt — so the fix
    // is separation, not deletion.
    expect(code).toContain("DAY_NAV_SEGMENT_DISABLED");
    expect(
      code.match(/aria-current="page"[\s\S]{0,160}?DAY_NAV_SEGMENT_DISABLED/),
    ).toBeNull();
  });

  it("the current state changes no text metric", () => {
    // The file promises the two arrows do not move under the thumb between
    // days. `font-*` on the current segment would change its advance width and
    // break that, so the state is carried by fill and ink only.
    const token = code.match(/const DAY_NAV_SEGMENT_CURRENT =\s*\n?\s*"([^"]+)"/)?.[1] ?? "";
    expect(token, "current-day token").not.toBe("");
    expect(token).not.toMatch(/font-(medium|semibold|bold)/);
    expect(token).not.toMatch(/\btext-(xs|base|lg)\b/);
    expect(token).toContain("min-h-[44px]");
    expect(token).toContain("px-3");
    expect(token).toContain("text-sm");
  });
});

describe("UX-01 QW2 · bounded, and provably not UX-03", () => {
  const nav = codeOnly(read(NAVLINK));
  const layout = codeOnly(read(LAYOUT) + "\n" + read("app/(app)/HeaderCluster.tsx") + "\n" + read("app/(app)/NotificationsBell.tsx"));

  it("only the five SECTION links moved (Waitlist is shown conditionally; Business is the BusinessMenu leaf); the wordmark and bell did not", () => {
    expect(layout).toContain('data-testid="nav-wordmark"');
    expect(layout).toContain('data-testid="nav-notifications"');
    expect(layout.match(/<PrimaryNavLink[\s>]/g) ?? []).toHaveLength(5);
  });

  it("exactly one rule decides 'current', and Dashboard is exact", () => {
    expect(nav).toContain("export function isCurrentSection");
    expect(nav.match(/aria-current/g) ?? []).toHaveLength(1);
    expect(layout).toMatch(/href="\/dashboard"\s+match="exact"/);
  });

});

describe("UX-01 QW2 · the matching rule itself", () => {
  // `isCurrentSection` is exported precisely so the rule can be exercised
  // directly rather than inferred from rendered output.

  it("lights the section it is on, and its subtree", async () => {
    const { isCurrentSection } = await import("@/app/(app)/PrimaryNavLink");
    expect(isCurrentSection("/clients", "/clients", "section")).toBe(true);
    expect(isCurrentSection("/clients/abc", "/clients", "section")).toBe(true);
    expect(isCurrentSection("/calendar", "/clients", "section")).toBe(false);
  });

  it("does not let one section claim a prefix-sharing sibling", async () => {
    const { isCurrentSection } = await import("@/app/(app)/PrimaryNavLink");
    expect(isCurrentSection("/records-archive", "/records", "section")).toBe(false);
  });

  it("keeps Dashboard and Business apart", async () => {
    const { isCurrentSection } = await import("@/app/(app)/PrimaryNavLink");
    expect(isCurrentSection("/dashboard/capacity", "/dashboard", "exact")).toBe(false);
    expect(
      isCurrentSection("/dashboard/capacity", "/dashboard/capacity", "section"),
    ).toBe(true);
  });

  it("tolerates a trailing slash, which this app does NOT canonicalise", async () => {
    // Codex P2. `next.config.ts` sets `skipTrailingSlashRedirect: true`, so
    // `/dashboard/` is served as-is and a raw equality check left the dashboard
    // with no current state while the dashboard was on screen.
    const { isCurrentSection } = await import("@/app/(app)/PrimaryNavLink");
    expect(isCurrentSection("/dashboard/", "/dashboard", "exact")).toBe(true);
    expect(isCurrentSection("/clients/", "/clients", "section")).toBe(true);
    // And the normalisation must not turn root into the empty string.
    expect(isCurrentSection("/", "/dashboard", "exact")).toBe(false);
  });

});

describe("CLN-006 executed focus-boundary decisions", () => {
  const first = { id: "first" } as HTMLElement;
  const middle = { id: "middle" } as HTMLElement;
  const last = { id: "last" } as HTMLElement;
  const outside = { id: "opener-or-panel" } as HTMLElement;
  const controls = [first, middle, last];

  it("Tab from the last control wraps to first", () => {
    expect(dialogTabTarget(controls, last, false)).toBe(first);
  });
  it("Shift+Tab from first wraps to last", () => {
    expect(dialogTabTarget(controls, first, true)).toBe(last);
  });
  it.each([false, true])("focus outside the set re-enters, reverse=%s", (reverse) => {
    expect(dialogTabTarget(controls, outside, reverse)).toBe(reverse ? last : first);
  });
  it("interior focus retains ordinary tab order in both directions", () => {
    expect(dialogTabTarget(controls, middle, false)).toBeNull();
    expect(dialogTabTarget(controls, middle, true)).toBeNull();
  });
  it("one control wraps to itself, no controls delegates panel parking", () => {
    expect(dialogTabTarget([first], first, false)).toBe(first);
    expect(dialogTabTarget([first], first, true)).toBe(first);
    expect(dialogTabTarget([], outside, false)).toBeNull();
  });
});
