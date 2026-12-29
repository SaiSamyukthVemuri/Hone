// @vitest-environment jsdom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { OverviewPanel } from "@/components/practice-finance/overview-panel";
import { ProfitLossPanel } from "@/components/practice-finance/profit-loss-panel";
import { StripeFeesCard } from "@/components/practice-finance/stripe-fees-card";
import { DEFAULT_EXPENSE_CATEGORIES } from "@/lib/practice-finance/categories";
import type { PracticeExpense } from "@/lib/practice-finance/expense";
import { buildOverview } from "@/lib/practice-finance/overview";
import { buildProfitAndLoss } from "@/lib/practice-finance/profit-and-loss";
import { sumEntries, type RevenueBook } from "@/lib/practice-finance/revenue";
import { buildStripeFeeBook, type StripeFeeBook, type StripeRecord } from "@/lib/practice-finance/stripe-fees";

const NOV = { start: "2026-11-01", end: "2026-11-30" };
const record = (id: string, over: Partial<StripeRecord> = {}): StripeRecord => ({
  id: `txn_${id}`, type: "charge", category: "charge", sourceId: `ch_${id}`, paymentIntentId: `pi_${id}`, chargeId: `ch_${id}`, createdAt: "2026-11-10T15:00:00Z",
  currency: "cad", amountCents: 10_000, stripeFeeCents: 320, feeTaxCents: 0, applicationFeeCents: 0, otherFeeCents: 0, ...over,
});
const book = (records: StripeRecord[], payments = ["a"]): StripeFeeBook => buildStripeFeeBook({
  from: NOV.start, read: { checkedAt: "2026-12-01T10:00:00Z", through: "2026-12-01", complete: true, failed: false }, records, localDate: (t) => t.slice(0, 10),
  payments: payments.map((id) => ({ id, visitDate: "2026-11-10", paymentIntentId: `pi_${id}`, chargeId: `ch_${id}`, amountCents: 10_000 })),
});
function revenue(cents: number, refund: number): RevenueBook {
  const entries = [{ date: "2026-11-10", practitioner: "Avery", grossCollectedCents: cents, refundsCents: refund, netCollectedCents: cents - refund, waivedCents: 0, unresolvedCount: 0, treatmentMinutes: 30, taxCollectedCents: 0 }];
  return { entries, months: [{ month: "2026-11", status: "exact", totals: sumEntries(entries) }] };
}
const none = () => {};
const input = (stripeFees: StripeFeeBook | null, refund = 0) => ({ currency: "CAD", period: NOV, revenue: revenue(10_000, refund), expenses: [], stripeFees });
function page(markup: string) {
  const host = document.createElement("div");
  host.innerHTML = markup;
  return host;
}
function overview(stripeFees: StripeFeeBook | null, refund = 0) {
  const host = page(renderToStaticMarkup(createElement(OverviewPanel, {
    overview: buildOverview({ ...input(stripeFees, refund), trendMonths: ["2026-11"] }), currency: "CAD", taxLabel: "GST/HST", multi: false, outstandingHref: null, profitability: null,
    budgets: { ok: true, months: 1, rows: [], target: null }, onDrill: none, onGoProfitability: none, onGoBudgets: none, onGoFees: none, period: NOV,
  })));
  const list = [...host.querySelectorAll("section, div")].flatMap((x) => [...x.children]).find((x) => x.tagName === "DL" && /Refunds|Net after payment fees/.test(x.textContent ?? ""))!;
  return { text: host.textContent ?? "", lines: [...list.querySelectorAll("dt")].map((dt) => [dt.firstChild!.textContent, dt.nextElementSibling!.textContent] as const) };
}
function profitAndLoss(stripeFees: StripeFeeBook) {
  const host = page(renderToStaticMarkup(createElement(ProfitLossPanel, { result: buildProfitAndLoss(input(stripeFees)), elapsed: null, lastYear: null, taxLabel: "GST/HST", onDrill: none })));
  return [...host.querySelectorAll("tbody tr")].map((tr) => [tr.querySelector("th")!.textContent, tr.querySelector("td")!.textContent] as const);
}
const amount = (s: string | null) => Math.round(Number((s ?? "").replace(/[$,]/g, "")) * 100);

describe("the list under Money in on the Overview", () => {
  it("adds up when read from top to bottom, with the refund already inside Money in", () => {
    const { lines, text } = overview(book([record("a")]), 4_000);
    expect(lines).toEqual([["Money in", "$60.00"], ["Stripe processing fees", "-$3.20"], ["Net after payment fees", "$56.80"]]);
    expect(lines.slice(0, -1).reduce((n, [, v]) => n + amount(v), 0)).toBe(5_680);
    expect(text).toContain("$40.00 in refunds is already taken off");
  });

  it("says nothing about refunds when there are none, and stays as it was while Stripe's fees aren't used", () => {
    expect(overview(book([record("a")])).text).not.toContain("already taken off");
    expect(overview(null, 4_000).lines).toEqual([["Refunds", "$40.00"], ["Payment processing fees", "$0.00"]]);
  });
});

describe("the first month with Stripe's fees beside a month without them", () => {
  const DEC = { start: "2026-12-01", end: "2026-12-31" };
  const WHY = "Spending and the result have no percentage, because the two periods don't both have card payment fees for every month.";
  const entry = (date: string) => ({ date, practitioner: "Avery", grossCollectedCents: 10_000, refundsCents: 0, netCollectedCents: 10_000, waivedCents: 0, unresolvedCount: 0, treatmentMinutes: 30, taxCollectedCents: 0 });
  const months = [entry("2026-11-10"), entry("2026-12-10")];
  const both: RevenueBook = { entries: months, months: months.map((e) => ({ month: e.date.slice(0, 7), status: "exact" as const, totals: sumEntries([e]) })) };
  const fees = (from: string) => buildStripeFeeBook({
    from, read: { checkedAt: "2027-01-01T10:00:00Z", through: "2027-01-01", complete: true, failed: false }, localDate: (t) => t.slice(0, 10),
    records: ["a", "b"].map((id) => record(id, { stripeFeeCents: 370 })),
    payments: [["a", "2026-11-10"], ["b", "2026-12-10"]].map(([id, visitDate]) => ({ id: id!, visitDate: visitDate!, paymentIntentId: `pi_${id}`, chargeId: `ch_${id}`, amountCents: 10_000 })),
  });
  const typed = { id: "e1", incurredOn: "2026-11-30", vendor: "Card company", description: "", categoryKey: "processing_fees", currency: "CAD", totalCents: 370, taxCents: 0, taxRecoverable: false, businessUsePercent: 100, lines: null, voidedAt: null } as unknown as PracticeExpense;
  function december(stripeFees: StripeFeeBook | null, expenses: PracticeExpense[] = []) {
    const o = buildOverview({ currency: "CAD", period: DEC, revenue: both, expenses, stripeFees, trendMonths: ["2026-11", "2026-12"] });
    if (!o.ok) throw new Error(o.reason);
    const text = page(renderToStaticMarkup(createElement(OverviewPanel, {
      overview: o, currency: "CAD", taxLabel: "GST/HST", multi: false, outstandingHref: null, profitability: null,
      budgets: { ok: true, months: 1, rows: [], target: null }, onDrill: none, onGoProfitability: none, onGoBudgets: none, onGoFees: none, period: DEC,
    }))).textContent!;
    return { bp: [o.revenueChangeBp, o.expensesChangeBp, o.bottomLineChangeBp], text };
  }

  it("shows no percentage for the totals with fees, and says why", () => {
    const { bp, text } = december(fees("2026-12-01"));
    expect(bp).toEqual([0, null, null]);
    expect(text).toContain(WHY);
    expect(text).not.toContain("3.7%");
  });

  it("compares as before when both months have fees, from Stripe or typed, or neither has", () => {
    for (const o of [december(fees("2026-11-01")), december(fees("2026-12-01"), [typed])]) {
      expect(o.bp).toEqual([0, 0, 0]);
      expect(o.text).not.toContain(WHY);
    }
    expect(december(null).bp).toEqual([0, null, 0]);
    expect(december(null).text).not.toContain(WHY);
  });

  describe("a quarter against the quarter before, with the first month inside the earlier one", () => {
    const days = ["10", "11", "12", "01", "02", "03"].map((m) => `${Number(m) > 3 ? 2026 : 2027}-${m}-10`);
    const all = days.map(entry);
    const book6: RevenueBook = { entries: all, months: all.map((e) => ({ month: e.date.slice(0, 7), status: "exact" as const, totals: sumEntries([e]) })) };
    const since = (from: string, pending = "") => buildStripeFeeBook({
      from, read: { checkedAt: "2027-04-01T10:00:00Z", through: "2027-04-01", complete: true, failed: false }, localDate: (t) => t.slice(0, 10),
      records: days.filter((d) => d !== pending).map((d) => record(d, { stripeFeeCents: 370 })),
      payments: days.map((d) => ({ id: d, visitDate: d, paymentIntentId: `pi_${d}`, chargeId: `ch_${d}`, amountCents: 10_000 })),
    });
    const cost = (day: string) => ({ ...typed, id: day, incurredOn: day }) as PracticeExpense;
    const quarter = (fees: StripeFeeBook, expenses: PracticeExpense[] = []) => {
      const o = buildOverview({ currency: "CAD", period: { start: "2027-01-01", end: "2027-03-31" }, revenue: book6, expenses, stripeFees: fees, trendMonths: [] });
      if (!o.ok) throw new Error(o.reason);
      return [o.revenueChangeBp, o.expensesChangeBp, o.bottomLineChangeBp, o.feesMissing];
    };
    it.each([["no typed cost", []], ["one typed cost for two such months", [cost("2026-11-30")]]] as const)("shows no percentage with %s", (_, costs) => {
      expect(quarter(since("2026-12-01"), [...costs])).toEqual([0, null, null, true]);
    });
    it("shows no percentage when a month since then has a payment but no fee yet, in either quarter", () => {
      for (const day of ["2026-11-10", "2027-03-10"]) {
        expect(quarter(since("2026-10-01", day))).toEqual([0, null, null, true]);
        expect(quarter(since("2026-10-01", day), [{ ...cost(day), stripeFeeOverlap: "separate" }])[3]).toBe(true);
      }
    });
    it("compares when each month has its fees, from Stripe or typed", () => {
      expect(quarter(since("2026-10-01"))).toEqual([0, 0, 0, false]);
      expect(quarter(since("2026-12-01"), [cost("2026-10-31"), cost("2026-11-30")])).toEqual([0, 0, 0, false]);
    });
  });

  it("compares as before when Stripe's fees are not used and one month has a typed fee", () => {
    const { bp, text } = december(null, [typed]);
    expect(bp).toEqual([0, -10_000, 384]);
    expect(text).not.toContain(WHY);
  });
});

describe("a fee Books doesn't have", () => {
  const cases = [
    ["Stripe's record has no fee", book([record("a", { stripeFeeCents: 0 })]), "No fee in Stripe's record", "1 card payment has no fee in Stripe's record."],
    ["the payment settled in another currency", book([record("a", { currency: "usd" })]), "In USD, not added", "1 fee is in USD and not added."],
    ["Stripe has no record yet", book([]), "Pending", "1 card payment is waiting for Stripe's fee record."],
  ] as const;
  it.each(cases)("is never shown as zero when %s", (_, stripeFees, shown, notice) => {
    const o = overview(stripeFees);
    expect(o.lines).toContainEqual(["Stripe processing fees", shown]);
    expect(o.text).toContain(notice);
    expect(o.text).toContain("aren't in the totals");
    expect(profitAndLoss(stripeFees)).toContainEqual(["Stripe processing fees", shown]);
  });

  it("is counted beside the fees Books does have", () => {
    const some = book([record("a"), record("b", { stripeFeeCents: 0 }), record("c", { currency: "usd" })], ["a", "b", "c", "d"]);
    expect(overview(some).lines).toContainEqual(["Stripe processing fees", "-$3.20 (3 missing)"]);
    expect(profitAndLoss(some)).toContainEqual(["Stripe processing fees", "-$3.20 (3 missing)"]);
  });

  it("says the same on Hone's own line", () => {
    const usd = { currency: "usd", applicationFeeCents: 50 };
    expect(overview(book([record("a", usd)])).lines).toContainEqual(["Hone platform fee", "In USD, not added"]);
    expect(overview(book([record("a", { applicationFeeCents: 50 })], ["a", "b"])).lines).toContainEqual(["Hone platform fee", "-$0.50 (1 pending)"]);
    expect(profitAndLoss(book([record("a", { applicationFeeCents: 50 }), record("b", usd)], ["a", "b"]))).toContainEqual(["Hone platform fee", "-$0.50 (1 missing)"]);
  });

  it("says to check, not zero, when Stripe's record doesn't settle a change to Hone's fee", () => {
    const back = record("b", { type: "adjustment", category: "fee", sourceId: "ch_a", paymentIntentId: "pi_a", chargeId: "ch_a", amountCents: 25, stripeFeeCents: 0 });
    const known = book([record("a", { applicationFeeCents: 50 }), back]);
    expect(overview(known).lines).toContainEqual(["Hone platform fee", "-$0.50 (1 to check)"]);
    expect(overview(known).lines).toContainEqual(["Stripe processing fees", "-$3.20"]);
    const again = record("f", { type: "refund_failure", category: "refund_failure", sourceId: "re_1", paymentIntentId: null, chargeId: null, amountCents: 5_000, stripeFeeCents: 0, applicationFeeCents: 25 });
    const unknown = book([record("a"), again]);
    expect(overview(unknown).lines).toContainEqual(["Hone platform fee", "To check"]);
    expect(overview(unknown).text).toContain("1 fee change in Stripe's record is unclear.");
    expect(profitAndLoss(unknown)).toContainEqual(["Hone platform fee", "To check"]);
  });

  it("names on the card what was taken again, given back or left out, and whether it is in the totals", () => {
    const card = (b: StripeFeeBook) => {
      const r = buildProfitAndLoss(input(b));
      return page(renderToStaticMarkup(createElement(StripeFeesCard, { api: {} as never, book: b, fees: r.ok ? r.total.paymentFees : null, currency: "CAD", categories: DEFAULT_EXPENSE_CATEGORIES, expenses: [], todayLocal: "2026-12-01", onFees: none, onExpenses: none }))).textContent!;
    };
    const paid = record("a", { applicationFeeCents: 50 });
    const again = record("f", { type: "refund_failure", category: "refund_failure", sourceId: "re_1", paymentIntentId: "pi_a", chargeId: "ch_a", amountCents: 5_000, stripeFeeCents: 0, applicationFeeCents: 25 });
    const back = record("b", { type: "adjustment", category: "fee", paymentIntentId: "pi_a", chargeId: "ch_a", sourceId: "ch_a", amountCents: 25, stripeFeeCents: 0 });
    expect(card(book([paid, again]))).toContain("Stripe took $0.25 of the Hone platform fee again. It is in the totals.");
    expect(card(book([paid, back]))).toContain("Stripe gave back $0.25 in fees, but its record doesn't show which fee. It isn't in the totals.");
    expect(card(book([paid, { ...again, paymentIntentId: null, chargeId: null }]))).toContain("its record names no payment. It isn't in the totals.");
    expect(card(book([paid]))).not.toMatch(/again|gave back/);
  });

  it("does not hide a Stripe charge that is known while a payment waits", () => {
    const radar = record("r", { type: "stripe_fee", category: "fee", sourceId: null, paymentIntentId: null, chargeId: null, amountCents: -700, stripeFeeCents: 0 });
    expect(overview(book([radar])).lines).toContainEqual(["Stripe processing fees", "-$7.00 (1 pending)"]);
  });
});
