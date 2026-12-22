import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BOOKINGS_NOW, CA, NOW, STUDIO, US, WITH_BOOKINGS, fakeSupabase, syntheticMonth, type Region, type Rows } from "../finance/fixtures/synthetic-month";

const h = vi.hoisted(() => ({ rows: {} as Rows, region: null as unknown as Region }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fakeSupabase(() => h.rows) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => fakeSupabase(() => h.rows) }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => true }));

import { localDateString } from "@/lib/booking/tz";
import { loadOverview } from "@/lib/business-analytics/server/overview-read";
import { loadPracticeMoneyFigures } from "@/lib/finance/practice-money";
import { loadStatementView } from "@/lib/finance/statement-read";
import { COLLECTION_UNITS, collectionBuckets, defaultUnit, unitFits } from "@/lib/practice-finance/collections";
import { buildMoneySteps, type MoneyStepKey } from "@/lib/practice-finance/money-steps";
import { buildOverview } from "@/lib/practice-finance/overview";
import { recordedPrices, type BillPriceRow, type SettlementPriceRow, type TaxRateRow } from "@/lib/practice-finance/recorded-price";
import { readRevenueBook } from "@/lib/practice-finance/repository";
import { revenueForPeriod } from "@/lib/practice-finance/revenue";
import { overviewRange, recordedValue, scopePeriod, serviceTotals, visitsIn } from "@/lib/practice-finance/service-book";
import { buildServiceBook, type VisitRow } from "@/lib/practice-finance/service-book-build";

const owner = { id: "p1", role: "owner" };
const NOVEMBER = { start: "2026-11-01", end: "2026-11-30" };
const db = () => fakeSupabase(() => h.rows) as never;
const studio = () => ({ id: STUDIO, name: "Synthetic", timezone: h.region.timezone }) as never;
const today = () => localDateString(new Date(), h.region.timezone);
const sum = (list: readonly number[]) => list.reduce((a, b) => a + b, 0);

function at(now: Date) { vi.setSystemTime(now); }
function use(region: Region, only: readonly string[] = WITH_BOOKINGS) {
  h.region = region;
  h.rows = syntheticMonth(region, only);
}
function serviceBook(period = overviewRange(today())) {
  const completed = h.rows.appointments.filter((a) => a.status === "completed").map((a) => a.id as string);
  const recorded = recordedPrices({
    appointmentIds: completed, currency: h.region.currency,
    settlements: h.rows.appointment_settlements.filter((s) => s.superseded_at === null) as unknown as SettlementPriceRow[],
    bills: h.rows.visit_bills.filter((b) => b.superseded_at === null) as unknown as BillPriceRow[],
    rates: h.rows.sale_tax_lines as unknown as TaxRateRow[],
  });
  return buildServiceBook({ period, now: new Date(), timezone: h.region.timezone, rows: h.rows.appointments as unknown as VisitRow[], practitionerNames: { p1: "Practitioner One", p2: "Practitioner Two" }, recorded })!;
}
const revenueBook = (months = ["2026-10", "2026-11", "2026-12"]) => readRevenueBook({ practitioner: owner, studio: studio() }, h.region.currency, months, db());

beforeEach(() => { vi.useFakeTimers({ now: BOOKINGS_NOW, toFake: ["Date"] }); });
afterEach(() => { vi.useRealTimers(); });

const REGIONS = [["Canadian studio, HST 13%", CA], ["US studio, no tax", US]] as const;

describe.each(REGIONS)("service value over the synthetic month: %s", (_name, region) => {
  beforeEach(() => use(region));

  it.each([
    ["a Thursday afternoon", "2026-11-26T18:00:00Z"],
    ["the night the clocks go back", "2026-11-01T06:30:00Z"],
    ["late on the last evening of the month", "2026-12-01T04:45:00Z"],
    ["a month with nothing in it", "2027-06-15T18:00:00Z"],
  ])("booked and completed equal the figures the dashboard showed, for today, week and month: %s", async (_when, now) => {
    at(new Date(now));
    const book = serviceBook();
    for (const scope of ["today", "week", "month"] as const) {
      const theirs = await loadPracticeMoneyFigures(STUDIO, h.region.timezone, scope, { viewerIsOwner: true });
      const mine = serviceTotals(visitsIn(book, scopePeriod(today(), scope))!);
      expect([scope, mine.booked.cents, mine.completed.cents]).toEqual([scope, theirs.bookedValueCents, theirs.completedValueCents]);
    }
  });

  it("the month splits into completed, still to come and past but not closed, with cancelled and no-show beside it", () => {
    const t = serviceTotals(visitsIn(serviceBook(), scopePeriod(today(), "month"))!);
    expect(t.completed).toEqual({ cents: 176000, visits: 21, unpriced: 3 });
    expect(t.upcoming).toEqual({ cents: 10000, visits: 2, unpriced: 1 });
    expect(t.past_open).toEqual({ cents: 18000, visits: 2, unpriced: 0 });
    expect(t.booked).toEqual({ cents: 204000, visits: 25, unpriced: 4 });
    expect(t.cancelled).toEqual({ cents: 10000, visits: 1, unpriced: 0 });
    expect(t.no_show).toEqual({ cents: 10000, visits: 1, unpriced: 0 });
  });

  it("the price recorded at the visit adds up to Analytics' completed service value, with the same visits missing", async () => {
    use(region, undefined);
    at(NOW);
    const filters = { period: "custom", from: NOVEMBER.start, to: NOVEMBER.end };
    const read = await loadOverview(owner, studio(), h.region.currency, filters as never, { strict: false, appointmentReads: "separate", clients: { sort: "spend", chip: "all", page: 1 } } as never, NOW, db());
    const analytics = (read as unknown as { view: { serviceValue: { value: { withEvidenceCents: number; withEvidenceVisits: number; missingVisits: number } } } }).view.serviceValue.value;
    expect(recordedValue(serviceBook(NOVEMBER).visits)).toEqual({ cents: analytics.withEvidenceCents, visits: analytics.withEvidenceVisits, missing: analytics.missingVisits });
  });
});

describe.each(REGIONS)("money collected over the synthetic month: %s", (_name, region) => {
  beforeEach(() => use(region));

  it("net equals the Statement and Money in for the same dates", async () => {
    const book = await revenueBook();
    const view = await loadStatementView(owner, studio(), "2026-11", h.region.currency, db());
    if (view.access !== "granted" || !view.ok) throw new Error("statement not available");
    const mine = revenueForPeriod(book, NOVEMBER);
    if (!mine.ok) throw new Error("not available");
    const s = view.statement.all;
    expect(mine.totals.netCollectedCents).toBe(s.collectedCents - s.kinds.refunded_partial.cents);
    const books = buildOverview({ currency: h.region.currency.toUpperCase(), period: NOVEMBER, revenue: { ...book, months: [...book.months, { month: "2025-11", status: "unavailable", totals: null }] }, expenses: [], trendMonths: [] });
    if (!books.ok) throw new Error("not available");
    expect(mine.totals.netCollectedCents).toBe(books.current.statementNetCents);
  });

  it("payment methods add up to payments taken, and payments less refunds to net", async () => {
    const r = revenueForPeriod(await revenueBook(), NOVEMBER);
    if (!r.ok) throw new Error("not available");
    expect(sum(Object.values(r.totals.grossByMethod!))).toBe(r.totals.grossCollectedCents);
    expect(r.totals.grossCollectedCents - r.totals.refundsCents).toBe(r.totals.netCollectedCents);
    expect(Object.keys(r.totals.grossByMethod!).sort()).toEqual(["card", "cash", "e_transfer"]);
  });

  it("days, weeks and months each add up to the period, whole or part", async () => {
    const book = await revenueBook();
    for (const period of [NOVEMBER, { start: "2026-11-04", end: "2026-11-25" }, { start: "2026-10-31", end: "2026-11-01" }]) {
      const whole = revenueForPeriod(book, period);
      if (!whole.ok) throw new Error("not available");
      for (const unit of COLLECTION_UNITS) {
        const buckets = collectionBuckets(book, period, unit, today())!;
        expect([unit, sum(buckets.map((b) => b.grossCents)), sum(buckets.map((b) => b.refundsCents)), sum(buckets.map((b) => b.netCents))])
          .toEqual([unit, whole.totals.grossCollectedCents, whole.totals.refundsCents, whole.totals.netCollectedCents]);
      }
    }
  });

  it("a refund made in a later month stays with the visit it pays back", async () => {
    const book = await revenueBook();
    const visit = book.entries.find((e) => e.appointmentId === "refundedCash")!;
    expect(visit).toMatchObject({ date: "2026-11-26", netCollectedCents: 0 });
    expect(visit.refundsCents).toBe(visit.grossCollectedCents);
    expect(revenueForPeriod(book, { start: "2026-12-01", end: "2026-12-31" })).toMatchObject({ ok: true, totals: { refundsCents: 0 } });
  });
});

describe.each(REGIONS)("the steps from booked to collected over the synthetic month: %s", (_name, region) => {
  beforeEach(() => use(region));
  const steps = async (period = NOVEMBER) => {
    const r = revenueForPeriod(await revenueBook(), period);
    if (!r.ok) throw new Error("not available");
    return { net: r.totals.netCollectedCents, ...buildMoneySteps({ visits: serviceBook(period).visits, entries: r.entries, netCollectedCents: r.totals.netCollectedCents }) };
  };

  it("start at booked, pass completed, end on the Statement's net, and leave nothing unexplained", async () => {
    for (const period of [NOVEMBER, { start: "2026-11-04", end: "2026-11-25" }, { start: "2026-10-31", end: "2026-11-01" }, { start: "2026-10-01", end: "2026-12-31" }]) {
      const m = await steps(period);
      const t = serviceTotals(serviceBook(period).visits);
      let running = t.booked.cents;
      for (const s of m.steps) {
        if (s.kind === "step") { running += s.cents; expect(sum(s.rows.map((r) => r.cents))).toBe(s.cents); }
        expect([s.key, s.runningCents]).toEqual([s.key, running]);
      }
      expect(running).toBe(m.net);
      expect(m.steps.find((s) => s.key === "completed")!.cents).toBe(t.completed.cents);
      expect(m.unexplained).toEqual({ cents: 0, rows: 0 });
    }
  });

  it("each visit is under the reason that is true of it", async () => {
    const m = await steps();
    const why = (key: MoneyStepKey) => (m.steps.find((s) => s.key === key)?.rows ?? []).map((r) => r.appointmentId).sort();
    expect(why("price_changed")).toEqual(["discount", "noPriceCard", "noPriceCash", "partRefundSplitCard", "refundedCash", "split", "voidThenTransfer"]);
    expect(why("waived")).toEqual(["waived"]);
    expect(why("not_collected")).toEqual(["partPaid", "settling", "stillOwes"]);
    expect(why("above_price")).toEqual(["partRefundSplitCard", "tip"]);
    expect(why("open_visits")).toEqual(["openPaid"]);
    expect(why("fees")).toEqual(["noShowFee"]);
    expect(why("refunds")).toEqual(["fullRefundSingleCard", "fullRefundSplitCard", "partRefundSplitCard", "refundedCash"]);
    expect(why("tax").length > 0).toBe(region.rate > 0);
    expect(m.asides.map((a) => a.key)).toEqual(["cancelled", "no_show"]);
  });
});

describe("the days, weeks and months of money collected", () => {
  beforeEach(() => use(CA));

  it("weeks start on Sunday and stop at the ends of the period", async () => {
    const weeks = collectionBuckets(await revenueBook(), { start: "2026-11-04", end: "2026-11-20" }, "week", "2026-12-22")!;
    expect(weeks.map((w) => [w.start, w.end])).toEqual([["2026-11-04", "2026-11-07"], ["2026-11-08", "2026-11-14"], ["2026-11-15", "2026-11-20"]]);
  });

  it("days that have not come yet are left out, unless money is already recorded on one", async () => {
    use(CA, ["todayDone"]);
    const quiet = collectionBuckets(await revenueBook(), NOVEMBER, "day", today())!;
    expect(quiet.at(-1)!.start).toBe("2026-11-26");
    use(CA, ["todayDone", "lateNight"]);
    expect(collectionBuckets(await revenueBook(), NOVEMBER, "day", today())!.at(-1)!.start).toBe("2026-11-30");
    expect(collectionBuckets(await revenueBook(), { start: "2027-01-01", end: "2027-01-31" }, "day", today())).toEqual([]);
  });

  it("a month that is only known as a whole is never split into days", async () => {
    const book = await revenueBook();
    const coarse = { entries: book.entries.filter((e) => !e.date.startsWith("2026-11")), months: book.months.map((m) => (m.month === "2026-11" ? { ...m, status: "month_only" as const } : m)) };
    expect(collectionBuckets(coarse, NOVEMBER, "day", today())).toBeNull();
    expect(collectionBuckets(coarse, NOVEMBER, "week", today())).toBeNull();
    expect(collectionBuckets(coarse, NOVEMBER, "month", today())).toHaveLength(1);
  });

  it("starts on a unit that fits the period and never offers one that does not", () => {
    const year = { start: "2026-01-01", end: "2026-12-31" }, quarter = { start: "2026-10-01", end: "2026-12-31" }, week = { start: "2026-11-01", end: "2026-11-07" };
    expect([year, quarter, NOVEMBER, week].map(defaultUnit)).toEqual(["month", "month", "week", "day"]);
    for (const p of [year, quarter, NOVEMBER, week]) expect(unitFits(defaultUnit(p), p)).toBe(true);
    expect([unitFits("day", year), unitFits("week", year), unitFits("day", NOVEMBER)]).toEqual([false, false, true]);
  });
});

describe("tax due on a price recorded at the visit", () => {
  const price = (s: Partial<SettlementPriceRow>, rates: number[] = []) => recordedPrices({
    appointmentIds: ["a"], currency: "cad", bills: [], rates: rates.map((rate_milli_pct) => ({ sale_id: "s", rate_milli_pct })),
    settlements: [{ id: "s", appointment_id: "a", currency: "cad", quoted_amount_cents: 10000, subtotal_cents: null, tax_cents: null, ...s }],
  }).get("a");

  it("a part payment is taxed on the whole agreed fee, one rate or two", () => {
    expect(price({ subtotal_cents: 5000, tax_cents: 650 }, [13000])).toEqual({ basis: "agreed_fee", priceCents: 10000, taxCents: 1300 });
    expect(price({ subtotal_cents: 5000, tax_cents: 749 }, [5000, 9975])).toEqual({ basis: "agreed_fee", priceCents: 10000, taxCents: 1498 });
  });

  it("a taxed part payment without its rate is unreadable rather than untaxed", () => {
    expect(price({ subtotal_cents: 5000, tax_cents: 650 })).toEqual({ basis: null, reason: "unreadable" });
  });

  it("two different agreed fees are ambiguous, and another currency is not evidence", () => {
    const base = { appointment_id: "a", subtotal_cents: null, tax_cents: null };
    const two = recordedPrices({ appointmentIds: ["a", "b"], currency: "cad", bills: [{ appointment_id: "a", currency: "cad", total_cents: 9000, tax_cents: null }], rates: [], settlements: [{ ...base, id: "s", currency: "cad", quoted_amount_cents: 10000 }, { ...base, id: "t", appointment_id: "b", currency: "usd", quoted_amount_cents: 5000 }] });
    expect(two.get("a")).toEqual({ basis: null, reason: "ambiguous" });
    expect(two.get("b")).toEqual({ basis: null, reason: "no_evidence" });
  });
});
