import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const page = readFileSync(join(process.cwd(), "app/(app)/financials/outstanding/page.tsx"), "utf8");

describe("/financials/outstanding", () => {
  it("is owner only and stays behind the same switch as the dashboard's unpaid list", () => {
    expect(page).toMatch(/practitioner\.role !== "owner"/);
    expect(page).toContain("dashboardUnpaidEnabled()");
    expect(page).toContain("viewerIsOwner: practitioner.role === \"owner\"");
  });
  it("collects through the existing appointment checkout and links to the existing payment history", () => {
    expect(page).toContain("`/calendar/${");
    expect(page).toContain("?tab=billing");
    expect(page).toContain("/financials/statements/");
    expect(page).not.toMatch(/Action\(|use server/);
  });
  it("is reachable from Financials", () => {
    const spine = readFileSync(join(process.cwd(), "app/(app)/financials/financial-spine.tsx"), "utf8");
    expect(spine).toContain('href="/financials/outstanding"');
  });
});
