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
  it("collects through the existing checkout modal, in place, and links to the existing payment history", () => {
    expect(page).toContain('import { CheckoutButton } from "@/components/checkout-button";');
    expect(page).toMatch(/<CheckoutButton[^>]*appointmentId=\{v\.appointmentId\}[^>]*status="completed"[^>]*label="Collect"/);
    expect(page).not.toMatch(/>\s*Collect\s*<\/Link>/);
    expect(page).toContain("?tab=billing");
    expect(page).toContain("/financials/statements/");
    expect(page).not.toMatch(/Action\(|use server/);
  });
  it("is reachable from Financials", () => {
    const spine = readFileSync(join(process.cwd(), "app/(app)/financials/financial-spine.tsx"), "utf8");
    expect(spine).toContain('href="/financials/outstanding"');
  });
});
