import { describe, expect, it } from "vitest";

import { buildAccountantExport } from "@/lib/practice-finance/accountant-export";
import { DEFAULT_EXPENSE_CATEGORIES } from "@/lib/practice-finance/categories";
import { drill } from "@/lib/practice-finance/drill";
import type { PracticeExpense } from "@/lib/practice-finance/expense";
import { buildOverview } from "@/lib/practice-finance/overview";
import { buildProfitAndLoss, spendingCents } from "@/lib/practice-finance/profit-and-loss";
import { sumEntries, type RevenueBook, type RevenueEntry } from "@/lib/practice-finance/revenue";
import { buildStripeFeeBook, feeProblems, NO_STRIPE_FEES, type CardPayment, type StripeFeeBook, type StripeRecord } from "@/lib/practice-finance/stripe-fees";

import { expense } from "./fixtures";

const NOV = { start: "2026-11-01", end: "2026-11-30" };
const READ = { checkedAt: "2026-12-01T10:00:00Z", through: "2026-12-01", complete: true, failed: false };
const localDate = (iso: string) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Toronto" }).format(new Date(iso));

const entry = (date: string, cents: number): RevenueEntry => ({ date, practitioner: "Avery", grossCollectedCents: cents, refundsCents: 0, netCollectedCents: cents, waivedCents: 0, unresolvedCount: 0, treatmentMinutes: 30, taxCollectedCents: 0 });
const revenue = (...entries: RevenueEntry[]): RevenueBook => ({ entries, months: ["2026-10", "2026-11", "2026-12"].map((month) => ({ month, status: "exact" as const, totals: sumEntries(entries.filter((e) => e.date.startsWith(month))) })) });
const record = (id: string, over: Partial<StripeRecord> = {}): StripeRecord => ({
  id: `txn_${id}`, type: "charge", category: "charge", sourceId: `ch_${id}`, paymentIntentId: `pi_${id}`, chargeId: `ch_${id}`, createdAt: "2026-11-10T15:00:00Z",
  currency: "cad", amountCents: 10_000, stripeFeeCents: 320, feeTaxCents: 0, applicationFeeCents: 0, otherFeeCents: 0, ...over,
});
const payment = (id: string, over: Partial<CardPayment> = {}): CardPayment => ({ id, visitDate: "2026-11-10", paymentIntentId: `pi_${id}`, chargeId: `ch_${id}`, amountCents: 10_000, ...over });
const book = (records: StripeRecord[], payments: CardPayment[], from = "2026-11-01"): StripeFeeBook => buildStripeFeeBook({ from, read: READ, records, payments, localDate });
const handRecorded = (over: Partial<PracticeExpense> = {}) => expense({ categoryKey: "processing_fees", vendor: "Stripe", totalCents: 32_000, taxCents: 0, taxRecoverable: false, incurredOn: "2026-11-28", ...over });

const input = (stripeFees: StripeFeeBook | null | undefined, expenses: PracticeExpense[] = [], rev = revenue(entry("2026-11-10", 1_000_000)), period = NOV) => ({ currency: "CAD", period, revenue: rev, expenses, stripeFees });
function pnl(...args: Parameters<typeof input>) {
  const r = buildProfitAndLoss(input(...args));
  if (!r.ok) throw new Error(r.reason);
  return r;
}
const spendingRows = (b: StripeFeeBook | null, expenses: PracticeExpense[], categoryKey?: string) =>
  drill({ kind: "spending", ...NOV, categoryKey }, { expenses, entries: [], income: [], categories: DEFAULT_EXPENSE_CATEGORIES, activity: { status: "available", appointments: [] }, currency: "CAD", taxSeparated: true, stripeFees: b });
const total = (rows: ReadonlyArray<{ cents: number }>) => rows.reduce((n, r) => n + r.cents, 0);

describe("Stripe's own fees in Books", () => {
  it("takes the fee Stripe recorded, not a percentage", () => {
    const t = pnl(book([record("a", { amountCents: 1_000_000, stripeFeeCents: 32_000 })], [payment("a", { amountCents: 1_000_000 })])).total;
    expect(t.paymentFees).toMatchObject({ stripeCents: 32_000, payments: 1, pendingCount: 0 });
    expect(t.netAfterFeesCents).toBe(968_000);
    expect(t.bottomLineCents).toBe(968_000);
  });

  it("changes nothing until the owner chooses a start date, and nothing before that date", () => {
    const e = [handRecorded(), handRecorded({ incurredOn: "2026-10-28", totalCents: 5_000 })];
    const rev = revenue(entry("2026-10-10", 200_000), entry("2026-11-10", 1_000_000));
    const both = { start: "2026-10-01", end: "2026-11-30" };
    const before = pnl(undefined, e, rev, both);
    expect(pnl(null, e, rev, both)).toEqual(before);
    expect(pnl(NO_STRIPE_FEES, e, rev, both)).toEqual(before);
    const records = [record("o", { createdAt: "2026-10-10T15:00:00Z" }), record("a")];
    const started = pnl(book(records, [payment("o", { visitDate: "2026-10-10" }), payment("a")]), e, rev, both);
    expect(started.columns[0]).toEqual(before.columns[0]);
    expect(started.columns[1]!.processingFeesCents).toBe(320);
  });

  it("never adds a hand-recorded cost and Stripe's fee for the same money", () => {
    const b = book([record("a", { stripeFeeCents: 32_000 })], [payment("a")]);
    const open = handRecorded();
    const t = pnl(b, [open]).total;
    expect(t.processingFeesCents).toBe(32_000);
    expect(t.recordedFeesCents).toBe(0);
    expect(t.paymentFees!.undecided).toEqual([{ expense: open, cents: 32_000, about: "stripe" }]);
    const same = pnl(b, [{ ...open, stripeFeeOverlap: "same" }]).total;
    expect([same.processingFeesCents, same.paymentFees!.undecided.length]).toEqual([32_000, 0]);
    const separate = pnl(b, [{ ...open, stripeFeeOverlap: "separate" }]).total;
    expect([separate.recordedFeesCents, separate.processingFeesCents, separate.paymentFees!.undecided.length]).toEqual([32_000, 64_000, 0]);
  });

  it("splits a receipt so only its processing part waits for the answer", () => {
    const split = expense({ categoryKey: "software", totalCents: 5_000, taxCents: 0, taxRecoverable: false, incurredOn: "2026-11-12", lines: [{ categoryKey: "software", amountCents: 3_000, taxCents: 0 }, { categoryKey: "processing_fees", amountCents: 2_000, taxCents: 0 }] });
    const t = pnl(book([], []), [split]).total;
    expect([t.operatingTotalCents, t.recordedFeesCents, t.paymentFees!.undecided[0]!.cents]).toEqual([3_000, 0, 2_000]);
  });

  it("dates a fee by its visit, even when Stripe was paid in another month", () => {
    const b = book([record("a", { createdAt: "2026-12-02T15:00:00Z" })], [payment("a", { visitDate: "2026-11-30" })]);
    expect(pnl(b).total.paymentFees!.stripeCents).toBe(320);
    expect(pnl(b, [], undefined, { start: "2026-12-01", end: "2026-12-31" }).total.paymentFees!.stripeCents).toBe(0);
  });

  it("uses the studio's own day for a Stripe charge that belongs to no payment", () => {
    const radar = record("r", { type: "stripe_fee", category: "fee", sourceId: null, paymentIntentId: null, chargeId: null, amountCents: -700, stripeFeeCents: 0, createdAt: "2026-12-01T03:30:00Z" });
    expect(pnl(book([radar], [])).total.paymentFees!.stripeCents).toBe(700);
  });

  it("keeps the fee after a refund, because Stripe does", () => {
    const refund = record("ar", { type: "refund", category: "refund", sourceId: "re_a", paymentIntentId: "pi_a", chargeId: "ch_a", amountCents: -10_000, stripeFeeCents: 0 });
    expect(pnl(book([record("a"), refund], [payment("a")])).total.paymentFees).toMatchObject({ stripeCents: 320, payments: 1 });
    const givenBack = { ...refund, stripeFeeCents: -290 };
    expect(pnl(book([record("a"), givenBack], [payment("a")])).total.paymentFees!.stripeCents).toBe(30);
  });

  it("counts a dispute's fee and names the disputed money without taking it off", () => {
    const dispute = record("d", { type: "adjustment", category: "dispute", sourceId: "du_1", paymentIntentId: "pi_a", chargeId: "ch_a", amountCents: -10_000, stripeFeeCents: 1_500 });
    const t = pnl(book([record("a"), dispute], [payment("a")])).total;
    expect(t.paymentFees).toMatchObject({ stripeCents: 1_820, disputedCents: 10_000 });
    expect(t.netAfterFeesCents).toBe(1_000_000 - 1_820);
  });

  it("keeps tax on fees as its own figure", () => {
    const taxFee = record("t", { type: "tax_fee", category: "tax", sourceId: null, paymentIntentId: null, chargeId: null, amountCents: -91, stripeFeeCents: 0 });
    const t = pnl(book([record("a", { stripeFeeCents: 320, feeTaxCents: 42 }), taxFee], [payment("a")])).total;
    expect(t.paymentFees).toMatchObject({ stripeCents: 320, taxCents: 133 });
    expect(t.processingFeesCents).toBe(453);
    expect(t.taxPaidOnPurchasesCents).toBe(0);
  });

  it("never treats a payout as income or as a cost", () => {
    const payout = record("p", { type: "payout", category: "payout", sourceId: "po_1", paymentIntentId: null, chargeId: null, amountCents: -900_000, stripeFeeCents: 0 });
    const t = pnl(book([payout], [])).total;
    expect([t.netRevenueCents, t.processingFeesCents, t.paymentFees!.unmatchedCents]).toEqual([1_000_000, 0, 0]);
  });

  it("leaves money Stripe only sets aside or moves out of every figure", () => {
    const moved = ["payout", "payout_cancel", "reserve_transaction", "transfer", "topup"].map((type) => record(type, { type, category: type, paymentIntentId: null, chargeId: null, amountCents: -50_000, stripeFeeCents: 0 }));
    const b = book(moved, []);
    expect([b.rows, b.unmatched]).toEqual([[], []]);
  });

  it("starts with a whole month: every fee of it counts, and a cost typed for any day of it is asked about", () => {
    const records = [record("early", { stripeFeeCents: 300 }), record("late", { stripeFeeCents: 400 })];
    const b = book(records, [payment("early", { visitDate: "2026-11-02" }), payment("late", { visitDate: "2026-11-15" })], "2026-11-01");
    const typed = handRecorded({ incurredOn: "2026-11-01", totalCents: 900 }), october = handRecorded({ incurredOn: "2026-10-31", totalCents: 500 });
    expect(pnl(b, [typed]).total).toMatchObject({ processingFeesCents: 700, recordedFeesCents: 0, paymentFees: { undecided: [{ cents: 900 }] } });
    expect(pnl(b, [{ ...typed, stripeFeeOverlap: "same" }]).total).toMatchObject({ processingFeesCents: 700, paymentFees: { undecided: [] } });
    expect(pnl(b, [{ ...typed, stripeFeeOverlap: "separate" }]).total).toMatchObject({ processingFeesCents: 1_600, paymentFees: { undecided: [] } });
    expect(pnl(b, [typed], undefined, { start: "2026-11-01", end: "2026-11-04" }).total.paymentFees).toMatchObject({ stripeCents: 300 });
    const oct = { start: "2026-10-01", end: "2026-10-31" };
    expect(pnl(b, [october], revenue(entry("2026-10-10", 200_000)), oct).total).toMatchObject({ paymentFees: null, processingFeesCents: 500 });
  });

  it("says a payment without a Stripe record is pending, never free", () => {
    const b = book([record("a")], [payment("a"), payment("b", { amountCents: 7_500 })]);
    const t = pnl(b).total;
    expect(t.paymentFees).toMatchObject({ pendingCount: 1, pendingCents: 7_500, noFeeCount: 0 });
    expect(feeProblems(b, t.paymentFees, NOV, "2026-12-23")).toEqual(["1 card payment is waiting for Stripe's fee record."]);
  });

  it("refuses an accountant's copy while Stripe is half read or a cost is unanswered", () => {
    const b = book([record("a")], [payment("a")]);
    const fees = pnl(b).total.paymentFees;
    expect(feeProblems(b, fees, NOV, "2026-12-23")).toEqual([]);
    expect(feeProblems({ ...b, read: { ...READ, through: "2026-11-20" } }, fees, NOV, "2026-12-23")).toHaveLength(1);
    expect(feeProblems({ ...b, read: { ...READ, through: "2026-11-20" } }, fees, NOV, "2026-11-20")).toEqual([]);
    expect(feeProblems({ ...b, read: { ...READ, complete: false } }, fees, NOV, "2026-12-23")).toHaveLength(1);
    expect(feeProblems(b, pnl(b, [handRecorded()]).total.paymentFees, NOV, "2026-12-23")).toHaveLength(1);
  });

  it("refuses an accountant's copy when Stripe's record has no fee, or the fee is in another currency", () => {
    const problems = (b: StripeFeeBook) => feeProblems(b, pnl(b).total.paymentFees, NOV, "2026-12-23");
    const wayOut = " To export, choose a later first month in Profit and loss and record those fees yourself, or stop using Stripe's fees there.";
    expect(problems(book([record("a", { stripeFeeCents: 0 })], [payment("a")]))).toEqual([`1 card payment has no fee in Stripe's record.${wayOut}`]);
    expect(problems(book([record("a", { currency: "usd" }), record("b", { currency: "usd" })], [payment("a"), payment("b")]))).toEqual([`2 fees are in USD and not added.${wayOut}`]);
  });

  it("shows another currency apart, never converted or added", () => {
    const t = pnl(book([record("a"), record("u", { currency: "usd", stripeFeeCents: 500 })], [payment("a"), payment("u")])).total;
    expect(t.paymentFees).toMatchObject({ stripeCents: 320, otherCurrency: [{ currency: "USD", cents: 500 }] });
  });

  it("names, and does not add, fees on payments that weren't taken in Hone and amounts it can't place", () => {
    const elsewhere = record("x", { paymentIntentId: "pi_x", chargeId: "ch_x", stripeFeeCents: 90 });
    const odd = record("y", { type: "adjustment", category: "other_adjustment", sourceId: null, paymentIntentId: null, chargeId: null, amountCents: -400, stripeFeeCents: 0 });
    expect(pnl(book([elsewhere, odd], [])).total.paymentFees).toMatchObject({ stripeCents: 0, unmatchedCents: 490 });
  });

  it("counts a record once when it was read twice", () => {
    expect(pnl(book([record("a"), record("a")], [payment("a")])).total.paymentFees!.stripeCents).toBe(320);
  });

  it("gives the accountant the lines, each Stripe record and no figure twice, and refuses while a fee is pending", () => {
    const e = [handRecorded({ stripeFeeOverlap: "same" }), handRecorded({ totalCents: 1_100, vendor: "Square", stripeFeeOverlap: "separate" })];
    const make = (b: StripeFeeBook) => buildAccountantExport({ studioName: "Maple", currency: "CAD", taxLabel: "GST/HST", pnl: pnl(b, e), expenses: e, payments: [{ localDate: "2026-11-10", type: "Payment", cents: 1_000_000, serviceName: null, method: "Card", reference: null } as never], receiptFiles: new Map(), outstanding: { status: "not_available", reason: "later" }, stripeFees: { book: b, todayLocal: "2026-12-23" } });
    const made = make(book([record("a", { amountCents: 1_000_000, stripeFeeCents: 32_000, feeTaxCents: 100 })], [payment("a")]));
    if (!made.ok) throw new Error(made.problems.join());
    const text = (name: string) => made.files.find((f) => f.name === name)!.text;
    expect(text("summary.csv")).toContain("Stripe processing fees,320.00");
    expect(text("summary.csv")).toContain("Net after payment fees,9668.00");
    expect(text("summary.csv")).not.toContain("Payment processing fees,");
    expect(text("profit-and-loss.csv")).toContain("Processing fees you recorded,'-11.00,'-11.00");
    expect(text("payment-fees.csv")).toContain("2026-11-10,Card payment,320.00,0.00,1.00,CAD,txn_a");
    const costs = text("expenses.csv").split("\n").slice(1).filter(Boolean).map((l) => l.split(",")[10]);
    expect(costs).toEqual(["0.00", "11.00"]);
    const late = make(book([], [payment("a")]));
    expect(late).toEqual({ ok: false, problems: ["1 card payment is waiting for Stripe's fee record."] });
  });

  it("opens every fee figure into rows that add up to it, in spending too", () => {
    const b = book([record("a", { stripeFeeCents: 320, feeTaxCents: 42 })], [payment("a")]);
    const e = [handRecorded(), handRecorded({ totalCents: 1_100, vendor: "Square", stripeFeeOverlap: "separate" }), expense({ incurredOn: "2026-11-03" })];
    const t = pnl(b, e).total;
    expect(total(spendingRows(b, e))).toBe(spendingCents(t));
    expect(total(spendingRows(b, e, "stripe_fees"))).toBe(320);
    expect(total(spendingRows(b, e, "stripe_fee_tax"))).toBe(42);
    expect(total(spendingRows(b, e, "recorded_processing_fees"))).toBe(1_100);
    expect(total(spendingRows(b, e, "processing_fees"))).toBe(t.processingFeesCents);
    const o = buildOverview({ ...input(b, e), trendMonths: ["2026-11"] });
    if (!o.ok) throw new Error(o.reason);
    expect(total(o.spending)).toBe(spendingCents(t));
    expect(o.spending.map((s) => s.key)).toEqual(expect.arrayContaining(["stripe_fees", "stripe_fee_tax", "recorded_processing_fees"]));
  });
});

describe("a running month with Stripe's fees", () => {
  const DEC = { start: "2026-12-01", end: "2026-12-31" };
  const running = (b: StripeFeeBook, rev: RevenueBook, expenses: PracticeExpense[] = []) => {
    const o = buildOverview({ ...input(b, expenses, rev, DEC), asOf: { preset: "this-month", todayLocal: "2026-12-24" }, trendMonths: [] });
    if (!o.ok) throw new Error(o.reason);
    return o;
  };
  const december = record("dec", { createdAt: "2026-12-10T15:00:00Z", stripeFeeCents: 640 });

  it("looks for missing fees in the days it compares, not in the whole month before", () => {
    const o = running(
      book([record("late", { createdAt: "2026-11-28T15:00:00Z" }), december], [payment("early"), payment("late", { visitDate: "2026-11-28" }), payment("dec", { visitDate: "2026-12-10" })]),
      revenue(entry("2026-11-10", 10_000), entry("2026-11-28", 10_000), entry("2026-12-10", 20_000)),
    );
    expect(o.compared?.previous).toEqual({ start: "2026-11-01", end: "2026-11-24" });
    expect([o.revenueChangeBp, o.feesMissing, o.expensesChangeBp, o.bottomLineChangeBp]).toEqual([10_000, true, null, null]);
  });

  it("still compares with days that had no money, which lack no fee", () => {
    const rent = (incurredOn: string) => expense({ totalCents: 10_000, taxCents: 0, incurredOn });
    const o = running(book([december], [payment("dec", { visitDate: "2026-12-10" })], "2026-12-01"), revenue(entry("2026-12-10", 20_000)), [rent("2026-11-05"), rent("2026-12-05")]);
    expect([o.feesMissing, o.expensesChangeBp]).toEqual([false, 640]);
  });
});
