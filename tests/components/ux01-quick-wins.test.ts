import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { dialogTabTarget } from "@/components/use-dialog-keyboard";
const ROOT = process.cwd();
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const codeOnly = (s: string) =>
  s
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .split("\n")
    .filter((l) => !/^\s*\/\//.test(l))
    .join("\n")
    .replace(/\/\*[\s\S]*?\*\//g, "");
const DASH = "app/(app)/dashboard/page.tsx";
const LAYOUT = "app/(app)/layout.tsx";
const NAVLINK = "app/(app)/PrimaryNavLink.tsx";
describe("UX-01 QW1 · the current day is not painted as disabled", () => {
  const code = codeOnly(read(DASH));
  it("the current segment has its OWN token", () => {
    expect(code).toContain("DAY_NAV_SEGMENT_CURRENT");
    expect(code).toContain("DAY_NAV_SEGMENT_CURRENT + DAY_NAV_DIVIDE");
  });
  it("the disabled token no longer dresses the current segment", () => {
    expect(code).toContain("DAY_NAV_SEGMENT_DISABLED");
    expect(
      code.match(/aria-current="page"[\s\S]{0,160}?DAY_NAV_SEGMENT_DISABLED/),
    ).toBeNull();
  });
  it("the current state changes no text metric", () => {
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
  const shell = codeOnly(read(LAYOUT) + "\n" + read("app/(app)/HeaderCluster.tsx"));
  it("adds no provider, context or global route-progress", () => {
    expect(nav).not.toContain("createContext");
    expect(nav).not.toContain("useContext");
    expect(nav).not.toContain("Provider");
    expect(nav).not.toContain("NProgress");
    expect(nav).not.toContain("router.events");
  });
  it("the shell stays a SERVER component", () => {
    expect(shell).not.toContain('"use client"');
  });
  it("introduces no tab primitive", () => {
    expect(nav).not.toContain("role=\"tab\"");
    expect(nav).not.toContain("SegmentedControl");
  });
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
  it("a section match requires a path boundary", () => {
    expect(nav).toContain("path.startsWith(`${target}/`)");
  });
});
describe("UX-01 QW2 · the matching rule itself", () => {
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
    const { isCurrentSection } = await import("@/app/(app)/PrimaryNavLink");
    expect(isCurrentSection("/dashboard/", "/dashboard", "exact")).toBe(true);
    expect(isCurrentSection("/clients/", "/clients", "section")).toBe(true);
    expect(isCurrentSection("/", "/dashboard", "exact")).toBe(false);
  });
  it("the config premise is real, not assumed", async () => {
    expect(read("next.config.ts")).toContain("skipTrailingSlashRedirect: true");
  });
});
describe("CLN-006 clinical dialogs use the existing keyboard contract", () => {
  it.each([
    "app/(app)/clients/[id]/images/TreatmentImagesManager.tsx",
    "app/(app)/clients/[id]/sessions/[sessionId]/DoneChartingButton.tsx",
    "components/quick-checkout-modal.tsx",
  ])("%s contains focus, restores its opener and keeps Escape available", (file) => {
    const code = codeOnly(read(file));
    expect(code).toContain("useDialogKeyboard");
    expect(code).toContain("ref={panelRef}");
    expect(code).toContain("tabIndex={-1}");
    expect(code).toContain("busy: false");
    expect(code).not.toContain('addEventListener("keydown"');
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
