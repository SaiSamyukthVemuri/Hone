import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { BUSINESS_MENU_ITEMS, OUTSTANDING_MENU_ITEM, isBusinessPath } = await import("@/lib/nav/business-menu");
const { NAV_ENTRIES, NON_SEARCHABLE_ROUTES, isNavEntryVisible } = await import("@/lib/search/navigation-registry");

const src = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

describe("the outstanding balances list is easy to reach, for owners only, while the unpaid switch is on", () => {
  it("is a Business menu item that the base list does not carry, so the switch decides", () => {
    expect(OUTSTANDING_MENU_ITEM).toEqual({ href: "/financials/outstanding", label: "Outstanding balances", testId: "nav-business-outstanding", match: "section" });
    expect(BUSINESS_MENU_ITEMS.map((i) => i.href)).not.toContain("/financials/outstanding");
    expect(isBusinessPath("/financials/outstanding")).toBe(true);
    expect(isBusinessPath("/financials/outstanding/")).toBe(true);
  });

  it("the owner-only desktop and mobile Business menus show it only when the switch is on", () => {
    const layout = src("app/(app)/layout.tsx");
    expect(layout).toMatch(/\{practitioner\.role === "owner" && <BusinessMenu showOutstanding=\{showOutstanding\} \/>\}/);
    expect(layout).toMatch(/const showOutstanding = practitioner\.role === "owner" && unpaidBalancesEnabled\(\);/);
    expect(layout).toMatch(/<HeaderCluster[\s\S]*?showOutstanding=\{showOutstanding\}/);
    expect(src("app/(app)/HeaderCluster.tsx")).toMatch(/<MobileMenu[\s\S]*?showOutstanding=\{showOutstanding\}/);
    expect(src("app/(app)/BusinessMenu.tsx")).toMatch(/showOutstanding \? \[OUTSTANDING_MENU_ITEM\] : \[\]/);
    expect(src("app/(app)/MobileMenu.tsx")).toMatch(/BUSINESS_MENU_ITEMS\.map\(\(item\) => workItem\(item, true\)\)\}\s*\{showOutstanding && workItem\(OUTSTANDING_MENU_ITEM, true\)\}/);
  });

  it("is found by owner search only when the switch is on", () => {
    const entry = NAV_ENTRIES.find((e) => e.href === "/financials/outstanding");
    expect(entry).toMatchObject({ visibility: "owner", requiresFlag: "unpaidBalances", title: "Outstanding balances" });
    expect(NON_SEARCHABLE_ROUTES.map((r) => r.route)).not.toContain("/financials/outstanding");
    const base = { isOwner: true, googleCalendarEnabled: false };
    expect(isNavEntryVisible(entry!, { ...base, unpaidBalancesEnabled: true })).toBe(true);
    expect(isNavEntryVisible(entry!, { ...base, unpaidBalancesEnabled: false })).toBe(false);
    expect(isNavEntryVisible(entry!, base)).toBe(false);
    expect(isNavEntryVisible(entry!, { isOwner: false, googleCalendarEnabled: false, unpaidBalancesEnabled: true })).toBe(false);
    expect(src("app/(app)/global-search-actions.ts")).toMatch(/unpaidBalancesEnabled: unpaidBalancesEnabled\(\)/);
  });
});
