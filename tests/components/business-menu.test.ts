import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BUSINESS_MENU_ITEMS, BUSINESS_MENU_LABEL, isBusinessPath } from "@/lib/nav/business-menu";
import { matchNavEntries, NAV_ENTRIES, NON_SEARCHABLE_ROUTES, type NavSearchContext } from "@/lib/search/navigation-registry";
const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
describe("the Business menu's destinations", () => {
  it("lists Overview, Financials, Statements, Analytics and Books in Business", () => {
    expect(BUSINESS_MENU_LABEL).toBe("Business");
    expect(BUSINESS_MENU_ITEMS.map((i) => [i.label, i.href])).toEqual([
      ["Overview", "/financials/overview"],
      ["Financials", "/financials"],
      ["Statements", "/financials/statement"],
      ["Analytics", "/financials/analytics"],
      ["Books", "/financials/books"],
    ]);
  });
  it("the menu reads as current on each page and its subtree, and on nothing else", () => {
    expect(isBusinessPath("/dashboard/capacity")).toBe(true);
    expect(isBusinessPath("/dashboard/capacity/")).toBe(true);
    expect(isBusinessPath("/financials/overview")).toBe(true);
    expect(isBusinessPath("/financials/overview-copy")).toBe(false);
    expect(isBusinessPath("/financials/statement")).toBe(true);
    expect(isBusinessPath("/financials/analytics")).toBe(true);
    expect(isBusinessPath("/financials/analytics/")).toBe(true);
    expect(isBusinessPath("/financials/analytics/clients")).toBe(true);
    expect(isBusinessPath("/financials/analytics/print")).toBe(true);
    expect(isBusinessPath("/financials/analytics-archive")).toBe(false);
    expect(isBusinessPath("/dashboard")).toBe(false);
    expect(isBusinessPath("/financials")).toBe(true);
    expect(isBusinessPath("/financials/")).toBe(true);
    expect(isBusinessPath("/financials/statement-archive")).toBe(false);
    expect(isBusinessPath(null)).toBe(false);
  });
});
describe("who sees the menu (presentation only)", () => {
  it("the desktop shell renders it for the owner role only, from the role it already resolved", () => {
    const layout = read("app/(app)/layout.tsx");
    expect(layout).toMatch(/\{practitioner\.role === "owner" && <BusinessMenu \/>\}/);
    expect(layout.match(/<BusinessMenu/g)).toHaveLength(1);
  });
  it("the page's own server-side owner check is untouched and still comes before any read", () => {
    const page = read("app/(app)/financials/statement/page.tsx");
    expect(page).toContain('practitioner.role !== "owner"');
    expect(page.indexOf('practitioner.role !== "owner"')).toBeLessThan(page.indexOf("await searchParams"));
  });
});
describe("global search advertises the statement to owners only", () => {
  const OWNER: NavSearchContext = { isOwner: true, googleCalendarEnabled: false };
  const PRACTITIONER: NavSearchContext = { isOwner: false, googleCalendarEnabled: false };
  it("is a real owner-only navigation entry, registered like Capacity, and no longer listed as unadvertised", () => {
    const entry = NAV_ENTRIES.find((e) => e.href === "/financials/statement");
    expect(entry?.visibility).toBe("owner");
    expect(entry?.category).toBe("Navigation");
    expect(NAV_ENTRIES.find((e) => e.href === "/dashboard/capacity")?.visibility).toBe("owner");
    expect(NON_SEARCHABLE_ROUTES.some((r) => r.route === "/financials/statement")).toBe(false);
  });
  it("an owner finds the service value and payments on Financials; a practitioner does not", () => {
    for (const q of ["financials", "service value", "refunds", "payments"]) {
      expect(matchNavEntries(q, OWNER).some((m) => m.entry.href === "/financials"), q).toBe(true);
      expect(matchNavEntries(q, PRACTITIONER).some((m) => m.entry.href === "/financials"), q).toBe(false);
    }
  });
  it("an owner finds it by name; a practitioner finds nothing for the same words", () => {
    expect(matchNavEntries("monthly statement", OWNER).some((m) => m.entry.href === "/financials/statement")).toBe(true);
    for (const q of ["monthly statement", "statement", "money statement", "month end"]) {
      expect(matchNavEntries(q, PRACTITIONER).some((m) => m.entry.href === "/financials/statement"), q).toBe(false);
    }
  });
});
