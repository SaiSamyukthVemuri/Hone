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
    expect(page).toMatch(/<CheckoutButton[^>]*appointmentId=\{v\.appointmentId\}[^>]*status="completed"[^>]*label=\{v\.partPaid \? COLLECT_BALANCE_LABEL : "Collect"\}/);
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

describe("empty balance summaries", () => {
  it.each([[true, 0, true], [false, 0, false], [true, 1, false], [false, 1, false]] as const)(
    "reports all clear only for a complete scan (%s) with zero unverified visits (%i)",
    async (scanComplete, unverified, clear) => {
      const { vi } = await import("vitest");
      vi.doMock("@/lib/supabase/queries", () => ({ requirePractitionerWithStudio: async () => ({ practitioner: { role: "owner" }, studio: { id: "synthetic", timezone: "UTC" } }) }));
      vi.doMock("@/lib/dashboard/unpaid-gate", () => ({ dashboardUnpaidEnabled: () => true }));
      vi.doMock("@/components/checkout-button", () => ({ CheckoutButton: () => null }));
      vi.doMock("@/lib/billing/outstanding-list", () => ({
        loadOutstandingBalances: async () => ({ ok: true, clients: [], scanComplete, scanned: 1, unverifiable: unverified ? [{ id: "visit", appointmentId: "visit", endsAt: "2026-01-01T10:00:00Z", clientName: "Client" }] : [] }),
        pageOf: () => ({ rows: [], page: 1, pages: 1 }),
      }));
      try {
        const { default: Page } = await import("@/app/(app)/financials/outstanding/page");
        const { renderToStaticMarkup } = await import("react-dom/server");
        const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({}) }));
        expect(html.includes("No client owes anything")).toBe(clear);
        if (!clear) expect(html).toContain("No outstanding balances were confirmed");
      } finally {
        vi.resetModules();
        vi.doUnmock("@/lib/supabase/queries");
        vi.doUnmock("@/lib/dashboard/unpaid-gate");
        vi.doUnmock("@/components/checkout-button");
        vi.doUnmock("@/lib/billing/outstanding-list");
      }
    },
  );
});
