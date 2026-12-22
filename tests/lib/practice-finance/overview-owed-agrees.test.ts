import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BOOKINGS_NOW, CA, STUDIO, US, WITH_BOOKINGS, fakeSupabase, syntheticMonth, type Region, type Rows } from "../finance/fixtures/synthetic-month";

const h = vi.hoisted(() => ({ rows: {} as Rows, region: null as unknown as Region }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fakeSupabase(() => h.rows) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => fakeSupabase(() => h.rows) }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => true }));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({ getStudioPaymentJurisdiction: async () => ({ ok: true, jurisdiction: { country: h.region.country, currency: h.region.currency } }) }));
vi.mock("@/lib/dashboard/unpaid-gate", () => ({ dashboardUnpaidEnabled: () => true }));

import { buildMoneySteps } from "@/lib/practice-finance/money-steps";
import { withPayments } from "@/lib/practice-finance/outstanding";
import { loadOutstanding } from "@/lib/practice-finance/outstanding-read";
import { readRevenueBook } from "@/lib/practice-finance/repository";
import { revenueForPeriod } from "@/lib/practice-finance/revenue";
import { loadServiceBook } from "@/lib/practice-finance/service-book-read";

const NOVEMBER = { start: "2026-11-01", end: "2026-11-30" };
beforeEach(() => { vi.useFakeTimers({ now: BOOKINGS_NOW, toFake: ["Date"] }); });
afterEach(() => { vi.useRealTimers(); });

describe.each([["Canadian studio, HST 13%", CA], ["US studio, no tax", US]] as const)("the outstanding list and the step called Not collected yet: %s", (_name, region) => {
  it("give the same balance for the same visit, and differ only where the list says it could not check", async () => {
    Object.assign(h, { region, rows: syntheticMonth(region, WITH_BOOKINGS) });
    const who = { practitioner: { id: "p1", role: "owner" }, studio: { id: STUDIO, name: "Synthetic", timezone: region.timezone } } as never;
    const [owed, service, revenue] = await Promise.all([loadOutstanding(who, region.currency), loadServiceBook(who, region.currency, NOVEMBER), readRevenueBook(who, region.currency, ["2026-11"], fakeSupabase(() => h.rows) as never)]);
    const paid = revenueForPeriod(revenue, NOVEMBER);
    if (owed.status !== "ok" || !service.ok || !paid.ok) throw new Error("not available");

    const steps = buildMoneySteps({ visits: service.book.visits, entries: paid.entries, netCollectedCents: paid.totals.netCollectedCents }).steps;
    const missing = new Map(steps.find((s) => s.key === "not_collected")!.rows.map((r) => [r.appointmentId, -r.cents]));
    expect(owed.visits.map((v) => v.appointmentId).sort()).toEqual(["partPaid", "stillOwes"]);
    for (const v of owed.visits) expect([v.appointmentId, missing.get(v.appointmentId)]).toEqual([v.appointmentId, v.owedCents]);
    const others = [...missing.keys()].filter((id) => !owed.visits.some((v) => v.appointmentId === id));
    expect(others).toEqual(["settling"]);
    expect(owed.unchecked).toBeGreaterThanOrEqual(others.length);
    expect(withPayments(owed.visits, revenue).map((v) => [v.appointmentId, (v.paidCents ?? 0) > 0]).sort()).toEqual([["partPaid", true], ["stillOwes", false]]);
  });
});
