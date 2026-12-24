import { describe, expect, it } from "vitest";

import { buildAccountantExport, paymentFeesCsv, profitAndLossCsv } from "@/lib/practice-finance/accountant-export";
import { DEFAULT_EXPENSE_CATEGORIES } from "@/lib/practice-finance/categories";
import { drill } from "@/lib/practice-finance/drill";
import type { PracticeExpense } from "@/lib/practice-finance/expense";
import { buildOverview } from "@/lib/practice-finance/overview";
import { buildProfitAndLoss } from "@/lib/practice-finance/profit-and-loss";
import { sumEntries, type RevenueBook, type RevenueEntry } from "@/lib/practice-finance/revenue";
import { buildStripeFeeBook, feeProblems, feeText, honeMissing, missingFeeNotes, stripeMissing, uncheckedNote, type CardPayment, type StripeFeeBook, type StripeRecord } from "@/lib/practice-finance/stripe-fees";

import { expense } from "./fixtures";

const NOV = { start: "2026-11-01", end: "2026-11-30" };
const READ = { checkedAt: "2026-12-31T10:00:00Z", through: "2026-12-31", complete: true, failed: false };
const entry = (date: string, cents: number, refund = 0): RevenueEntry => ({ date, practitioner: "Avery", grossCollectedCents: cents, refundsCents: refund, netCollectedCents: cents - refund, waivedCents: 0, unresolvedCount: 0, treatmentMinutes: 30, taxCollectedCents: 0 });
const revenue = (...entries: RevenueEntry[]): RevenueBook => ({ entries, months: ["2026-10", "2026-11", "2026-12"].map((month) => ({ month, status: "exact" as const, totals: sumEntries(entries.filter((e) => e.date.startsWith(month))) })) });
const record = (id: string, over: Partial<StripeRecord> = {}): StripeRecord => ({
  id: `txn_${id}`, type: "charge", category: "charge", sourceId: `ch_${id}`, paymentIntentId: `pi_${id}`, chargeId: `ch_${id}`, createdAt: "2026-11-10T15:00:00Z",
  currency: "cad", amountCents: 1_000_000, stripeFeeCents: 32_000, feeTaxCents: 0, applicationFeeCents: 5_000, otherFeeCents: 0, ...over,
});
const feeBack = (id: string, over: Partial<StripeRecord> = {}) => record(id, { id: `txn_back_${id}`, type: "application_fee_refund", category: "platform_earning_refund", sourceId: `fr_${id}`, amountCents: 2_500, stripeFeeCents: 0, applicationFeeCents: 0, ...over });
const paid: CardPayment = { id: "a", visitDate: "2026-11-10", paymentIntentId: "pi_a", chargeId: "ch_a", amountCents: 1_000_000 };
const book = (records: StripeRecord[], payments: CardPayment[] = [paid]): StripeFeeBook => buildStripeFeeBook({ from: "2026-11-01", read: READ, records, payments, localDate: (iso) => iso.slice(0, 10) });
const input = (stripeFees: StripeFeeBook | null, rev = revenue(entry("2026-11-10", 1_000_000)), period = NOV) => ({ currency: "CAD", period, revenue: rev, expenses: [], stripeFees });
function pnl(...args: Parameters<typeof input>) {
  const r = buildProfitAndLoss(input(...args));
  if (!r.ok) throw new Error(r.reason);
  return r;
}
const rows = (b: StripeFeeBook, categoryKey?: string, period = NOV) =>
  drill({ kind: "spending", ...period, categoryKey }, { expenses: [], entries: [], income: [], categories: DEFAULT_EXPENSE_CATEGORIES, activity: { status: "available", appointments: [] }, currency: "CAD", taxSeparated: true, stripeFees: b });
const total = (list: ReadonlyArray<{ cents: number }>) => list.reduce((n, r) => n + r.cents, 0);

describe("Hone's transaction fee in Books", () => {
  it("takes 320.00 for Stripe and 50.00 for Hone off 10,000.00 and leaves 9,630.00", () => {
    const t = pnl(book([record("a")])).total;
    expect(t.paymentFees).toMatchObject({ stripeCents: 32_000, honeCents: 5_000 });
    expect([t.netRevenueCents, t.processingFeesCents, t.netAfterFeesCents, t.bottomLineCents]).toEqual([1_000_000, 37_000, 963_000, 963_000]);
  });

  it("keeps Hone's fee out of Stripe's line, and opens it into its own rows", () => {
    const b = book([record("a")]);
    expect(rows(b, "hone_transaction_fees").map((r) => [r.title, r.cents])).toEqual([["Card payment", 5_000]]);
    expect(total(rows(b, "stripe_fees"))).toBe(32_000);
    expect(total(rows(b))).toBe(37_000);
    expect(total(rows(b, "processing_fees"))).toBe(37_000);
  });

  it("gives back what Hone returned with a refund, in the month of the visit when Stripe names the payment", () => {
    const both = { start: "2026-11-01", end: "2026-12-31" };
    const r = pnl(book([record("a"), feeBack("a", { createdAt: "2026-12-05T15:00:00Z" })]), revenue(entry("2026-11-10", 1_000_000, 500_000)), both);
    expect(r.columns.map((c) => c.paymentFees?.honeCents)).toEqual([2_500, 0]);
    expect(r.columns[0]!.netAfterFeesCents).toBe(500_000 - 32_000 - 2_500);
  });

  it("dates a returned fee that names no payment by Stripe's day, and never drops it", () => {
    const loose = feeBack("x", { id: "txn_loose", type: "adjustment", category: "fee", paymentIntentId: null, chargeId: null, createdAt: "2026-12-05T15:00:00Z" });
    const b = book([record("a"), loose]);
    const r = pnl(b, revenue(entry("2026-11-10", 1_000_000)), { start: "2026-11-01", end: "2026-12-31" });
    expect(r.columns.map((c) => c.paymentFees?.honeCents)).toEqual([5_000, -2_500]);
    expect(r.total.paymentFees).toMatchObject({ stripeCents: 32_000, honeCents: 2_500, unmatchedCents: 0 });
    expect(rows(b, "hone_transaction_fees", { start: "2026-12-01", end: "2026-12-31" }).map((x) => [x.title, x.cents])).toEqual([["Hone transaction fee returned", -2_500]]);
  });

  it("has no Hone line for a studio that pays none, on screen or in the export", () => {
    const b = book([record("a", { applicationFeeCents: 0 })]);
    const p = pnl(b);
    expect(p.total.paymentFees).toMatchObject({ honeCents: 0, honeCount: 0 });
    expect(profitAndLossCsv(p)).not.toContain("Hone transaction fee");
    const o = buildOverview({ ...input(b), trendMonths: ["2026-11"] });
    expect(o.ok && o.spending.map((x) => x.label)).toEqual(["Stripe processing fees"]);
  });

  it("keeps the line when a fee and its return cancel out", () => {
    const b = book([record("a"), feeBack("a", { amountCents: 5_000 })]);
    expect(pnl(b).total.paymentFees).toMatchObject({ honeCents: 0, honeCount: 2 });
    expect(profitAndLossCsv(pnl(b))).toContain("Hone transaction fee,0.00,0.00");
  });

  it("gives the overview and the accountant the same Hone figure, once", () => {
    const b = book([record("a")]);
    const o = buildOverview({ ...input(b), trendMonths: ["2026-11"] });
    expect(o.ok && o.spending.map((x) => [x.label, x.cents])).toEqual([["Stripe processing fees", 32_000], ["Hone transaction fee", 5_000]]);
    const csv = profitAndLossCsv(pnl(b)).split("\n").filter((l) => /fees?[ ,]/.test(l));
    expect(csv).toEqual(["Stripe processing fees,'-320.00,'-320.00", "Hone transaction fee,'-50.00,'-50.00", "Tax on payment fees,0.00,0.00", "Processing fees you recorded,0.00,0.00", "Net after payment fees,9630.00,9630.00"]);
  });

  it("lists Hone's fee beside Stripe's on each record the accountant gets", () => {
    const csv = paymentFeesCsv(book([record("a"), feeBack("a")]), NOV.start, NOV.end).split("\n");
    expect(csv.slice(1, 3)).toEqual(["2026-11-10,Card payment,320.00,50.00,0.00,CAD,txn_a", "2026-11-10,Hone transaction fee returned,0.00,'-25.00,0.00,CAD,txn_back_a"]);
  });

  it("does not add a Hone fee in another currency", () => {
    const t = pnl(book([record("a", { currency: "usd" })])).total;
    expect(t.paymentFees).toMatchObject({ stripeCents: 0, honeCents: 0, honeCount: 1, otherCurrency: [{ currency: "USD", cents: 37_000 }] });
  });
});

// Shapes and amounts as Stripe's sandbox returned them for Canada and the United States, with made-up ids.
describe("Hone's fee given back or taken again, as Stripe records it on the studio's account", () => {
  const plain = { stripeFeeCents: 0, applicationFeeCents: 0 };
  const card = (amountCents: number, fee: number, stripe = 0) => record("a", { amountCents, applicationFeeCents: fee, stripeFeeCents: stripe });
  const refund = (n: number, cents: number) => record("a", { ...plain, id: `txn_re${n}`, type: "refund", category: "refund", sourceId: `re_${n}`, amountCents: -cents });
  const back = (n: number, cents: number, over: Partial<StripeRecord> = {}) => record("a", { ...plain, id: `txn_fee${n}`, type: "adjustment", category: "fee", amountCents: cents, ...over });
  const dispute = (cents: number, over: Partial<StripeRecord> = {}) => record("a", { ...plain, id: "txn_du", type: "adjustment", category: "dispute", sourceId: "du_1", amountCents: -cents, ...over });
  const failed = (cents: number, fee: number, over: Partial<StripeRecord> = {}) => record("a", { ...plain, id: "txn_fail", type: "refund_failure", category: "refund_failure", sourceId: "re_1", amountCents: cents, applicationFeeCents: fee, ...over });
  const fees = (...records: StripeRecord[]) => pnl(book(records)).total.paymentFees!;
  const problems = (...records: StripeRecord[]) => feeProblems(book(records), fees(...records), NOV, "2026-12-31");

  it.each([
    ["one part", [card(11_300, 57), refund(1, 3_766), back(1, 19)], 38, 0],
    ["every part, with Stripe's own rounding", [card(22_500, 113, 683), refund(1, 7_500), back(1, 38), refund(2, 7_500), back(2, 38), refund(3, 7_500), back(3, 37)], 0, 683],
    ["the whole payment at once", [card(10_000, 50, 320), refund(1, 10_000), back(1, 50)], 0, 320],
    ["a refund made outside Hone, before the next part is back", [card(10_000, 50), refund(1, 2_500), back(1, 13), refund(2, 7_500)], 37, 0],
  ] as const)("goes to the Hone line and leaves Stripe's alone after a refund of %s", (_, records, honeCents, stripeCents) => {
    expect(fees(...records)).toMatchObject({ honeCents, stripeCents, unclearCount: 0, unmatchedCents: 0 });
  });

  it("does not depend on the order the records are read in", () => {
    expect(fees(back(1, 13), refund(1, 2_500), card(10_000, 50))).toMatchObject({ honeCents: 37, stripeCents: 0, unclearCount: 0 });
  });

  it("opens under its own name", () => {
    expect(rows(book([card(10_000, 50), refund(1, 5_000), back(1, 25)]), "hone_transaction_fees").map((r) => [r.title, r.cents])).toEqual([["Card payment", 50], ["Hone transaction fee returned", -25]]);
  });

  it.each([["the whole payment", 10_000, 50], ["a part of it", 4_000, 20]] as const)("shows the same after a lost dispute over %s, apart from the disputed money", (_, lost, returned) => {
    expect(fees(card(10_000, 50, 320), dispute(lost, { stripeFeeCents: 1_500 }), back(1, returned))).toMatchObject({ honeCents: 50 - returned, stripeCents: 1_820, disputedCents: lost, unclearCount: 0 });
  });

  it("adds a refund and a lost dispute on one payment", () => {
    expect(fees(card(10_000, 50), refund(1, 4_000), back(1, 20), dispute(6_000), back(2, 30))).toMatchObject({ honeCents: 0, unclearCount: 0 });
  });

  it("sends a fee returned for a dispute the studio won to the owner's check", () => {
    const won = record("a", { ...plain, id: "txn_won", type: "adjustment", category: "dispute_reversal", sourceId: "du_1", amountCents: 10_000 });
    expect(fees(card(10_000, 50, 320), dispute(10_000), won, back(1, 50))).toMatchObject({ honeCents: 50, stripeCents: 320, unclearCount: 1, unclearBackCents: 50 });
  });

  it.each([
    ["nothing was given back to the client", [card(10_000, 50, 320), back(1, 25)]],
    ["it is not the refunded share", [card(10_000, 50, 320), refund(1, 5_000), back(1, 40)]],
    ["it is more than the fee", [card(10_000, 50, 320), refund(1, 10_000), back(1, 60)]],
    ["it is in another currency than the payment", [card(10_000, 50, 320), refund(1, 5_000), back(1, 25, { currency: "usd" })]],
  ] as const)("puts it in neither line and says so when %s", (_, records) => {
    expect(fees(...records)).toMatchObject({ honeCents: 50, stripeCents: 320, unclearCount: 1 });
    expect(problems(...records).join()).toContain("1 fee change in Stripe's record is unclear.");
  });

  it("does not guess while the payment's own record is missing", () => {
    expect(fees(refund(1, 5_000), back(1, 25))).toMatchObject({ honeCents: 0, stripeCents: 0, honeCount: 1, unclearCount: 1, unclearBackCents: 25 });
  });

  it("leaves a correction by Stripe in Stripe's line when the payment never carried a Hone fee", () => {
    expect(fees(card(10_000, 0, 320), refund(1, 5_000), back(1, 25))).toMatchObject({ honeCents: 0, honeCount: 0, stripeCents: 295, unclearCount: 0 });
  });

  it("does not count a returned fee on a card payment that wasn't taken in Hone", () => {
    const b = book([card(10_000, 50), refund(1, 5_000), back(1, 25)], []);
    expect(pnl(b).total.paymentFees).toMatchObject({ honeCents: 0, stripeCents: 0, unmatchedCents: 25, unclearCount: 0 });
  });

  it("leaves out a fee returned for a visit before the first month, without asking about it", () => {
    const early: CardPayment = { ...paid, visitDate: "2026-10-20" };
    expect(pnl(book([refund(1, 5_000), back(1, 25)], [early])).total.paymentFees).toMatchObject({ honeCents: 0, honeCount: 0, stripeCents: 0, unmatchedCents: 0, unclearCount: 0 });
  });

  it("counts and names the fee Stripe takes again when a refund fails", () => {
    const all = [card(10_000, 50, 320), refund(1, 5_000), back(1, 25), failed(5_000, 25)];
    expect(fees(...all)).toMatchObject({ honeCents: 50, stripeCents: 320, honeRetakenCents: 25, unclearCount: 0 });
    expect(rows(book(all), "hone_transaction_fees").map((r) => [r.title, r.cents])).toContainEqual(["Hone transaction fee after a failed refund", 25]);
  });

  // Both sandboxes, 24 December 2026: the entry of a fee returned by hand names the failed refund, and through it the charge.
  const byHand = (n: number, cents: number, over: Partial<StripeRecord> = {}) => back(n, cents, { id: `txn_hand${n}`, sourceId: "re_1", ...over });
  it.each([
    ["the part of a failed refund", [card(10_000, 50, 320), refund(1, 5_000), back(1, 25), failed(5_000, 25), byHand(1, 25)], 25],
    ["the shortfall after everything was lost", [card(10_000, 50, 320), refund(1, 5_000), back(1, 25), failed(5_000, 25), dispute(10_000), back(2, 25), byHand(1, 25)], 0],
    ["the whole fee after a whole refund failed", [card(10_000, 50, 320), refund(1, 10_000), back(1, 50), failed(10_000, 50), dispute(10_000), byHand(1, 50)], 0],
    ["in two parts", [card(10_000, 50, 320), refund(1, 10_000), back(1, 50), failed(10_000, 50), byHand(1, 20), byHand(2, 30)], 0],
  ] as const)("a Hone fee returned by hand stays in the Hone line: %s", (_, records, honeCents) => {
    expect(fees(...records)).toMatchObject({ honeCents, stripeCents: 320, unclearCount: 0, unmatchedCents: 0 });
    expect(problems(...records)).toEqual([]);
  });

  it("puts a return by hand to the check when it is more than what was taken again on that refund", () => {
    expect(fees(card(10_000, 50, 320), refund(1, 5_000), back(1, 25), failed(5_000, 25), byHand(1, 26))).toMatchObject({ honeCents: 50, stripeCents: 320, unclearCount: 1, unclearBackCents: 26 });
    expect(fees(card(10_000, 50, 320), refund(1, 5_000), back(1, 25), failed(5_000, 25), byHand(1, 25, { sourceId: "re_9" }))).toMatchObject({ honeCents: 50, stripeCents: 320, unclearCount: 1 });
  });

  it("says To check while Hone itself has not compared the payment's fee, and keeps the export waiting", () => {
    const b = book([card(10_000, 50, 320)], [{ ...paid, amountCents: 10_000, honeFeeUnchecked: true }]);
    const f = pnl(b).total.paymentFees!;
    expect(f).toMatchObject({ honeCents: 50, uncheckedCount: 1 });
    expect(feeText(f.honeCents, honeMissing(f), "$0.50")).toBe("$0.50 (1 to check)");
    expect(feeText(0, honeMissing(f), "$0.00")).toBe("To check");
    expect(feeText(f.stripeCents, stripeMissing(f), "$3.20")).toBe("$3.20");
    expect(feeProblems(b, f, NOV, "2026-12-31")).toEqual(["1 card payment is waiting for Hone to check its transaction fee with Stripe. Press Check Stripe now in Profit and loss, then export again. If it stays, contact Hone."]);
    expect(missingFeeNotes(f)).toEqual({ waiting: [], lasting: [] });
    expect(uncheckedNote(f)).toBe("Hone hasn't checked its transaction fee with Stripe for 1 card payment yet. The fee is in the totals and may still change.");
  });

  it("keeps the returned part when Stripe takes nothing again", () => {
    expect(fees(card(10_000, 50), refund(1, 5_000), back(1, 25), failed(5_000, 0))).toMatchObject({ honeCents: 25, honeRetakenCents: 0, unclearCount: 0 });
  });

  it("never shows a fee taken again as zero when Stripe names no payment for it", () => {
    const loose = failed(5_000, 25, { paymentIntentId: null, chargeId: null });
    expect(fees(card(10_000, 0, 320), loose)).toMatchObject({ honeCents: 0, honeCount: 1, unclearCount: 1, unclearTakenCents: 25, unmatchedCents: 0 });
    expect(problems(card(10_000, 0, 320), loose)).toHaveLength(1);
  });
});

describe("a Hone transaction fee the owner also recorded by hand", () => {
  const byHand = (over: Partial<PracticeExpense> = {}) => expense({ categoryKey: "platform_fees", vendor: "Hone", totalCents: 5_000, taxCents: 0, taxRecoverable: false, incurredOn: "2026-11-01", ...over });
  const withCosts = (b: StripeFeeBook, expenses: PracticeExpense[], period = NOV) => {
    const r = buildProfitAndLoss({ ...input(b, undefined, period), expenses });
    if (!r.ok) throw new Error(r.reason);
    return r.total;
  };

  it("is not taken off twice, is asked about, and keeps the export waiting", () => {
    const b = book([record("a")]);
    const cost = byHand();
    const t = withCosts(b, [cost]);
    expect(t.bottomLineCents).toBe(963_000);
    expect(t.paymentFees!.undecided).toEqual([{ expense: cost, cents: 5_000, about: "hone" }]);
    expect(feeProblems(b, t.paymentFees, NOV, "2026-12-31")).toEqual(["1 cost you recorded may already be in Stripe's records. Answer the question in Profit and loss first."]);
  });

  it("follows the owner's answer: the same fee stays out, a different platform's cost counts under Platform Fees", () => {
    const b = book([record("a")]);
    const same = withCosts(b, [byHand({ stripeFeeOverlap: "same" })]);
    expect([same.bottomLineCents, same.paymentFees!.undecided.length]).toEqual([963_000, 0]);
    const other = withCosts(b, [byHand({ stripeFeeOverlap: "separate" })]);
    expect([other.bottomLineCents, other.recordedFeesCents, other.paymentFees!.undecided.length]).toEqual([958_000, 0, 0]);
    expect(other.operating).toEqual([{ key: "platform_fees", label: "Platform Fees", cents: 5_000 }]);
  });

  it("leaves Platform Fees alone for a studio that pays no Hone fee, and in the months before the first one", () => {
    const noHone = book([record("a", { applicationFeeCents: 0 })]);
    expect(withCosts(noHone, [byHand()])).toMatchObject({ operatingTotalCents: 5_000, paymentFees: { undecided: [] } });
    const later = buildStripeFeeBook({ from: "2026-10-01", read: READ, records: [record("a")], payments: [paid], localDate: (iso) => iso.slice(0, 10) });
    const rev = { entries: [], months: ["2026-10", "2026-11"].map((month) => ({ month, status: "exact" as const, totals: sumEntries([]) })) };
    const r = buildProfitAndLoss({ currency: "CAD", period: { start: "2026-10-01", end: "2026-11-30" }, revenue: rev, expenses: [byHand({ incurredOn: "2026-10-31" }), byHand({ incurredOn: "2026-11-01" })], stripeFees: later });
    expect(r.ok && r.columns.map((c) => [c.operatingTotalCents, c.paymentFees?.undecided.length])).toEqual([[5_000, 0], [0, 1]]);
  });

  it("asks about the month the card was charged when the visit came later", () => {
    const early = buildStripeFeeBook({ from: "2026-10-01", read: READ, records: [record("a", { createdAt: "2026-10-20T15:00:00Z" })], payments: [paid], localDate: (iso) => iso.slice(0, 10) });
    expect(early.honeFrom).toBe("2026-10-01");
  });
});

describe("the Hone transaction fee in the accountant's export", () => {
  const files = (b: StripeFeeBook) => {
    const made = buildAccountantExport({ studioName: "Maple", currency: "CAD", taxLabel: "GST/HST", pnl: pnl(b), expenses: [],
      payments: [{ localDate: "2026-11-10", type: "Payment", cents: 1_000_000, serviceName: null, method: "Card", reference: null, platformFee: { cents: 5_000, returnedCents: 0 } } as never],
      receiptFiles: new Map(), outstanding: { status: "not_available", reason: "later" }, stripeFees: { book: b, todayLocal: "2026-12-23" } });
    if (!made.ok) throw new Error(made.problems.join());
    return made.files;
  };

  // Constraint: payments carry the 0597 fee here, so this fails when the fee branch is merged unchanged.
  it("never says the fee is taken off and also that it is not", () => {
    const all = files(book([record("a")])).map((f) => f.text).join("\n");
    expect(all).toContain("Hone transaction fee,50.00");
    expect(all).not.toMatch(/not taken off above|Not taken off any total|only once it is recorded as an expense|processing fees are not in this export/i);
  });

  const both = [{ date: "2026-10-20", cents: 200_000, fee: 1_000 }, { date: "2026-11-10", cents: 1_000_000, fee: 5_000 }] as const;
  const listed = (b: StripeFeeBook | null, returnedCents: number | null = 0) => {
    const made = buildAccountantExport({ studioName: "Maple", currency: "CAD", taxLabel: "GST/HST", pnl: pnl(b, revenue(...both.map((x) => entry(x.date, x.cents))), OCT_NOV), expenses: [],
      payments: both.map((x) => ({ localDate: x.date, type: "Payment", cents: x.cents, serviceName: null, method: "Card", reference: null, platformFee: { cents: x.fee, returnedCents, returnedForDisputesCents: returnedCents } }) as never),
      receiptFiles: new Map(), outstanding: { status: "not_available", reason: "later" }, stripeFees: b && { book: b, todayLocal: "2026-12-23" } });
    if (!made.ok) throw new Error(made.problems.join());
    return (name: string) => made.files.find((f) => f.name === name)!.text;
  };

  const OCT_NOV = { start: "2026-10-01", end: "2026-11-30" };
  it("names a Hone fee from before the first month with its dates, and only that one", () => {
    const nov = buildStripeFeeBook({ from: "2026-11-01", read: READ, records: [record("a")], payments: [paid], localDate: (iso) => iso.slice(0, 10) });
    const file = listed(nov);
    expect(file("summary.csv")).toContain("Hone transaction fee,50.00");
    expect(file("summary.csv")).toMatch(/Hone transaction fee on card payments from 2026-10-01 to 2026-10-31, less what Hone returned \(not taken off above\)"?,10\.00/);
    expect(file("export-checks.csv")).toMatch(/Hone transaction fee from 2026-10-01 to 2026-10-31,Listed/);
    expect(file("export-checks.csv")).not.toContain("processing fees are not in this export");
    expect(file("README.txt")).toContain("If payments.csv also shows the Hone transaction fee, from 2026-11-01 on it is the same money.");
    expect(listed(nov, null)("summary.csv")).toMatch(/from 2026-10-01 to 2026-10-31.*not known for every payment/);
  });

  it("lists every payment's Hone fee apart while Books has no fee line", () => {
    const file = listed(null);
    expect(file("summary.csv")).toMatch(/Hone transaction fee on card payments, less what Hone returned \(not taken off above\)"?,60\.00/);
    expect(file("export-checks.csv")).toContain("Stripe's own processing fees are not in this export.");
  });

  it("tells the accountant that payments.csv and payment-fees.csv show one fee, not two", () => {
    const readme = files(book([record("a")])).find((f) => f.name === "README.txt")!.text;
    expect(readme).toContain("If payments.csv also shows the Hone transaction fee, it is the same money. Count it once.");
    expect(files(book([record("a", { applicationFeeCents: 0 })])).find((f) => f.name === "README.txt")!.text).not.toContain("Count it once");
  });
});
