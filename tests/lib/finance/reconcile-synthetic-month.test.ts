import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CA, NOW, STUDIO, US, fakeSupabase, syntheticMonth, type Region, type Rows } from "./fixtures/synthetic-month";

const h = vi.hoisted(() => ({ rows: {} as Rows, region: null as unknown as Region }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fakeSupabase(() => h.rows) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => fakeSupabase(() => h.rows) }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => true }));
vi.mock("@/lib/record-keeping/queries", () => ({ getClientProcedureRecords: async () => [] }));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({
  getStudioPaymentJurisdiction: async () => ({ ok: true, jurisdiction: { country: h.region.country, currency: h.region.currency } }),
}));

import { statementMoneySummary } from "@/lib/billing/visit-money";
import { SOURCES_COLLECTED_NOTE } from "@/lib/business-analytics/copy";
import { loadOverview } from "@/lib/business-analytics/server/overview-read";
import { getPracticeDashboardMetrics } from "@/lib/dashboard/practice-metrics";
import { loadOwnerClientStatement } from "@/lib/finance/owner-client-statement";
import { loadQuickbooksExport } from "@/lib/finance/quickbooks-read";
import { partialRefundedCents, refundPendingCents } from "@/lib/finance/statement-document";
import { loadStatementView } from "@/lib/finance/statement-read";
import { buildOverview } from "@/lib/practice-finance/overview";
import { readRevenueBook } from "@/lib/practice-finance/repository";

const owner = { id: "p1", role: "owner" };
const NOVEMBER = { start: "2026-11-01", end: "2026-11-30" };
const db = () => fakeSupabase(() => h.rows) as never;
const studio = () => ({ id: STUDIO, name: "Synthetic", timezone: h.region.timezone }) as never;
const sum = (list: readonly number[]) => list.reduce((a, b) => a + b, 0);

function use(region: Region, only?: readonly string[]) {
  h.region = region;
  h.rows = syntheticMonth(region, only);
}

async function studioStatement() {
  const view = await loadStatementView(owner, studio(), "2026-11", h.region.currency, db());
  if (view.access !== "granted" || !view.ok) throw new Error("statement not available");
  return view.statement;
}

async function quickbooks() {
  const file = await loadQuickbooksExport(owner, studio(), h.region.currency, NOVEMBER.start, NOVEMBER.end, db());
  if (file.access !== "granted" || !file.ok) throw new Error("QuickBooks file not available");
  return {
    payments: sum(file.rows.filter((r) => r.cents > 0).map((r) => r.cents)),
    refunds: -sum(file.rows.filter((r) => r.cents < 0).map((r) => r.cents)),
    lateNightDates: file.rows.filter((r) => r.clientName.includes("lateNight")).map((r) => r.localDate),
  };
}

async function books() {
  const book = await readRevenueBook({ practitioner: owner, studio: studio() }, h.region.currency, ["2026-11"], db());
  const view = buildOverview({ currency: h.region.currency.toUpperCase(), period: NOVEMBER, revenue: withEmptyMonths(book), expenses: [], trendMonths: [] });
  if (!view.ok) throw new Error("Books not available");
  return { ...view.current, taxUnknownFor: book.entries.filter((e) => e.taxCollectedCents === null).map((e) => e.appointmentId) };
}

function withEmptyMonths(book: Awaited<ReturnType<typeof readRevenueBook>>) {
  return { ...book, months: [...book.months, ...["2025-11", "2026-10"].map((month) => ({ month, status: "unavailable" as const, totals: null }))] };
}

async function clientStatements() {
  const november = h.rows.appointments.filter((a) => a.id !== "octoberLate");
  return Promise.all(november.map(async (a) => {
    const r = await loadOwnerClientStatement({ practitioner: owner, studio: studio(), clientId: a.client_id, monthParam: undefined, viewParam: "history", now: NOW } as never);
    if (!r.ok) throw new Error("client statement not available");
    return statementMoneySummary(r.document.totals, partialRefundedCents(r.document), r.document.awaiting.length, refundPendingCents(r.document));
  }));
}

async function analyticsCollected() {
  const filters = { period: "custom", from: NOVEMBER.start, to: NOVEMBER.end };
  const read = await loadOverview(owner, studio(), h.region.currency, filters as never, { strict: false, appointmentReads: "separate", clients: { sort: "spend", chip: "all", page: 1 } } as never, NOW, db());
  const collected = (read as { view: { collected: { available: true; value: { headlineCents: number } } } }).view.collected;
  return collected.value.headlineCents;
}

describe.each([["Canadian studio, HST 13%", CA], ["US studio, no tax", US]] as const)("one synthetic month: %s", (_name, region) => {
  beforeEach(() => use(region));

  it("payments, refunds and net agree on Books, the QuickBooks file and the client statements", async () => {
    const [b, q, c] = await Promise.all([books(), quickbooks(), clientStatements()]);
    expect(b.grossCollectedCents).toBe(region === CA ? 148560 : 134000);
    expect(b.refundsCents).toBe(region === CA ? 27120 : 24000);
    expect(b.statementNetCents).toBe(b.grossCollectedCents - b.refundsCents);
    expect(q).toMatchObject({ payments: b.grossCollectedCents, refunds: b.refundsCents });
    expect(sum(c.map((s) => s.collectedCents))).toBe(b.grossCollectedCents);
    expect(sum(c.map((s) => s.refundedCents))).toBe(b.refundsCents);
    expect(sum(c.map((s) => s.netCents))).toBe(b.statementNetCents);
  });

  it("Studio Statement and Analytics differ from Books only by the refunds they do not take off", async () => {
    const [b, s, analytics] = await Promise.all([books(), studioStatement(), analyticsCollected()]);
    expect(s.all.collectedCents).toBe(b.grossCollectedCents - s.all.kinds.refunded_card_session.cents);
    expect(s.all.collectedCents - s.all.kinds.refunded_partial.cents).toBe(b.statementNetCents);
    expect(analytics).toBe(s.all.collectedCents);
    expect(s.all.kinds.refunded_partial.cents).toBeGreaterThan(0);
    expect(SOURCES_COLLECTED_NOTE).toContain("A refund on a split payment is not taken off.");
    expect(SOURCES_COLLECTED_NOTE).not.toContain("excludes refunds");
  });

  it("a visit belongs to the studio's own month, late at night and on the day the clocks change", async () => {
    const visits = (await studioStatement()).visits.map((v) => v.appointmentId);
    expect(visits).toContain("lateNight");
    expect(visits).toContain("dstCash");
    expect(visits).not.toContain("octoberLate");
    expect((await quickbooks()).lateNightDates).toEqual(["2026-11-30"]);
  });
});

describe("tax in Books over the synthetic month", () => {
  const ORDINARY = ["dstCash", "exemptTransfer", "card", "tip"];

  it("a no-show fee and full refunds leave the recorded tax separated", async () => {
    use(CA, ORDINARY);
    const plain = await books();
    expect(plain).toMatchObject({ statementNetCents: 39600, taxCollectedCents: 2600, bottomLineKind: "estimated_operating_profit" });
    use(CA, [...ORDINARY, "noShowFee", "fullRefundSingleCard", "fullRefundSplitCard"]);
    const withFee = await books();
    expect(withFee).toMatchObject({ statementNetCents: 44600, taxCollectedCents: 2600, netRevenueCents: 42000, bottomLineKind: "estimated_operating_profit" });
  });

  it("only visits paid through a bill are still without a recorded tax", async () => {
    use(CA);
    expect(new Set((await books()).taxUnknownFor)).toEqual(new Set(["split", "discount", "partRefundSplitCard", "voidThenTransfer"]));
  });

  it("a studio that records no tax is never shown a tax figure", async () => {
    use(US);
    expect(await books()).toMatchObject({ taxCollectedCents: null, bottomLineKind: "cash_surplus_tax_inclusive" });
  });

  it("a refund still being checked keeps the tax unknown even when the recorded refunds equal the payment", async () => {
    use(CA, ["fullRefundSplitCard"]);
    expect((await books()).taxUnknownFor).toEqual([]);
    h.rows.payment_refund_reviews.push({ id: "review", studio_id: STUDIO, appointment_id: "fullRefundSplitCard", attempt_id: "k-fullRefundSplitCard", amount_cents: 11300, currency: "cad", resolved_at: null });
    expect((await books()).taxUnknownFor).toEqual(["fullRefundSplitCard"]);
  });

  it("a fee refunded in full beside a taxed payment leaves that payment's tax as recorded", async () => {
    use(CA, ["card", "fullRefundSingleCard"]);
    const refunded = h.rows.payment_charge_attempts.find((r) => r.id === "k-fullRefundSingleCard")!;
    h.rows.payment_charge_attempts = [h.rows.payment_charge_attempts[0]!, { ...refunded, id: "fee", charge_reason: "no_show_fee", appointment_id: "card", session_id: null, amount_cents: 5000, refund_amount_cents: 5000, tax_settings_id: null, subtotal_cents: null, tax_cents: null }];
    expect(await books()).toMatchObject({ grossCollectedCents: 16300, refundsCents: 5000, taxCollectedCents: 1300, taxUnknownFor: [] });
  });
});

describe("refund count on the dashboard snapshot", () => {
  beforeEach(() => { vi.useFakeTimers({ now: new Date("2026-11-30T18:00:00Z"), toFake: ["Date"] }); });
  afterEach(() => { vi.useRealTimers(); });
  const refunds = async () => (await getPracticeDashboardMetrics(STUDIO, h.region.timezone, "month", { viewerIsOwner: true })).money?.testPayments.refunds;

  it("counts refunds of split card payments as well as single card payments", async () => {
    use(CA);
    expect(await refunds()).toBe(3);
  });

  it("counts a card payment refunded twice as two refunds, and its own summary fields only once", async () => {
    use(CA, ["partRefundSplitCard"]);
    const first = h.rows.payment_refunds[0]!;
    h.rows.payment_refunds.push({ ...first, id: "second", amount_cents: 1000 });
    Object.assign(h.rows.payment_charge_attempts[0]!, { refund_status: "succeeded", refund_amount_cents: 5520 });
    expect(await refunds()).toBe(2);
  });

  it("leaves out refunds that failed or are pending, copies of single card refunds, and refunds of cash", async () => {
    use(CA, ["fullRefundSingleCard", "partRefundSplitCard"]);
    const real = h.rows.payment_refunds.find((r) => r.legacy === false)!;
    h.rows.payment_refunds.push(
      { ...real, id: "failed", status: "failed" },
      { ...real, id: "pending", status: "pending_stripe" },
      { ...real, id: "cash", attempt_id: null, external_payment_id: "x" },
    );
    expect(await refunds()).toBe(2);
  });
});
