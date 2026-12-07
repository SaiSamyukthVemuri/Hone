import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const calls = vi.hoisted(() => ({ jurisdiction: 0, load: 0, role: "owner", result: null as unknown }));

vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({ practitioner: { role: calls.role }, studio: { id: "studio-1", timezone: "America/Toronto" } }),
}));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({
  getStudioPaymentJurisdiction: async () => {
    calls.jurisdiction++;
    return { ok: true, jurisdiction: { currency: "cad" } };
  },
}));
vi.mock("@/lib/business-analytics/server/overview-read", () => ({
  loadOverview: async () => {
    calls.load++;
    return calls.result ?? { access: "granted", ok: false, reason: "read_failed", notices: [] };
  },
}));

import AnalyticsOverviewPage from "@/app/(app)/financials/analytics/page";
import { STATEMENTS_OWNER_ONLY } from "@/lib/finance/statement-screen";

beforeEach(() => Object.assign(calls, { jurisdiction: 0, load: 0, role: "owner", result: null }));

describe("the Overview page: owner gate before any read", () => {
  it("every role but owner sees the owner-only sentence and NO read is made", async () => {
    for (const role of ["practitioner", "assistant", "admin", "", "OWNER"]) {
      Object.assign(calls, { jurisdiction: 0, load: 0, role });
      const tree = await AnalyticsOverviewPage({ searchParams: Promise.resolve({}) });
      expect(JSON.stringify(tree), role).toContain(STATEMENTS_OWNER_ONLY);
      expect(calls.jurisdiction, role).toBe(0);
      expect(calls.load, role).toBe(0);
    }
  });
  it("an owner whose read fails sees a stated failure, not a partial page", async () => {
    const tree = await AnalyticsOverviewPage({ searchParams: Promise.resolve({}) });
    expect(calls.load).toBe(1);
    expect(JSON.stringify(tree)).toContain("Nothing is shown rather than a partial figure");
  });
});

describe("the corrected-dates form echoes only a plain date", () => {
  const render = async (from: string, to: string) => {
    calls.result = {
      access: "granted", ok: false, reason: "period_invalid", notices: ["The dates were not accepted (range reversed)."],
      params: { periodKind: "custom", from, to, compare: "last_year", practitioner: { kind: "all" }, series: "money" },
      practitionerOptions: [],
    };
    return renderToStaticMarkup((await AnalyticsOverviewPage({ searchParams: Promise.resolve({}) })) as never);
  };
  it("junk, a long string and a non-date leave the field empty, and none of the text reaches the page", async () => {
    for (const bad of ["<script>alert(1)</script>", "x".repeat(5000), "not-a-date", "2026-1-1", "2026-12-01T00:00", " 2026-12-01", "2026-12-01\n"]) {
      const html = await render(bad, bad);
      expect(html, bad.slice(0, 20)).not.toContain(bad.trim().slice(0, 12) === "" ? "\u0000" : bad.trim().slice(0, 12));
      expect(html.length, "no unbounded echo").toBeLessThan(60_000);
      expect(html).toMatch(/name="from"[^>]*value=""|value=""[^>]*name="from"|name="from"(?![^>]*value=)/);
    }
  });
});
