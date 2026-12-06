import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

function read(rel: string): string {
  return readFileSync(join(process.cwd(), rel), "utf8");
}

const LAYOUT = read("app/(app)/layout.tsx") + "\n" + read("app/(app)/HeaderCluster.tsx");
const RECORDS_PAGE = read("app/(app)/records/page.tsx");

describe("header fit", () => {
  it("nav links cannot wrap mid-label", () => {
    expect(LAYOUT).toMatch(/<nav[^>]*className="[^"]*whitespace-nowrap[^"]*"/);
  });

  it("the two nav landmarks are individually named", () => {
    expect(LAYOUT).toMatch(/aria-label="Primary navigation"/);
    expect(read("app/(app)/MobileMenu.tsx")).toMatch(
      /aria-label="Mobile navigation"/,
    );
  });

  it("the Records nav item renders the short label to /records", () => {
    const item = LAYOUT.match(
      /<(\w+)[^>]*href="\/records"[^>]*>([\s\S]*?)<\/\1>/,
    );
    expect(item).not.toBeNull();
    expect(item![2].trim()).toBe("Records");
    expect(item![2]).not.toMatch(/Record Keeping/);
  });

  it("the page heading still says Record Keeping", () => {
    expect(RECORDS_PAGE).toMatch(/>\s*\n?\s*Record Keeping\s*\n?\s*<\/h1>/);
  });

  it("Dashboard, Settings, Admin, account, and sign out remain reachable", () => {
    const ACCOUNT = read("app/(app)/AccountMenu.tsx");
    const MOBILE = read("app/(app)/MobileMenu.tsx");
    expect(LAYOUT).toMatch(/>\s*Dashboard\s*</);
    expect(LAYOUT).toMatch(/<AccountMenu/);
    for (const menu of [ACCOUNT, MOBILE]) {
      expect(menu).toContain('"/settings"');
      expect(menu).toMatch(/Admin/);
      expect(menu).toMatch(/Sign out/);
    }
  });

  it("Business is an OWNER-ONLY menu on both breakpoints, listing Capacity, Statements and Analytics", () => {
    const MOBILE = read("app/(app)/MobileMenu.tsx");
    const LIST = read("lib/nav/business-menu.ts");
    expect(LAYOUT).toMatch(/\{practitioner\.role === "owner" && <BusinessMenu \/>\}/);
    expect(MOBILE).toMatch(/role === "owner" && \(\s*<div role="group"[\s\S]*?BUSINESS_MENU_ITEMS\.map/);
    expect(LIST).toContain('href: "/dashboard/capacity", label: "Capacity"');
    expect(LIST).toContain('href: "/financials/statement", label: "Statements"');
    expect(LIST).toContain('href: "/financials/analytics", label: "Analytics"');
    for (const [name, src] of [
      ["layout", LAYOUT],
      ["mobile menu", MOBILE],
    ] as const) {
      expect(src, `${name} must take the routes from the shared list`).not.toMatch(/"\/dashboard\/capacity"|"\/financials\/statement"|"\/financials\/analytics"/);
    }
    expect(existsSync(join(process.cwd(), "app/(app)/business"))).toBe(false);
    expect(LAYOUT.match(/requirePractitionerWithStudio\(\)/g)?.length).toBe(1);
    expect(LAYOUT).not.toMatch(/getCurrentPractitioner\b/);
  });

  it("the header stays hidden in print mode for the print/export views", () => {
    expect(LAYOUT).toMatch(/<header className="[^"]*print:hidden[^"]*"/);
  });
});
