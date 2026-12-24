import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/" }));
import { readMoneyForAppointments } from "@/lib/finance/statement-money-read";
import { buildStatement } from "@/lib/finance/statement";
import { quickbooksCsv, quickbooksRows, QUICKBOOKS_COLUMNS } from "@/lib/finance/quickbooks-export";
import { paymentsCsv } from "@/lib/practice-finance/accountant-export";
import { QUICKBOOKS_EXPORT_HINT } from "@/app/(app)/financials/statement/quickbooks-export-form";
import { StatementView } from "@/app/(app)/financials/statement/statement-view";

const VISIT = "22222222-2222-4222-8222-222222222222";
const card = (over: Record<string, unknown> = {}) => ({
  id: "att-1", appointment_id: VISIT, session_id: null, charge_reason: "session_payment", status: "succeeded", amount_cents: 10000, currency: "usd", stripe_livemode: true, refund_status: null, refund_amount_cents: null,
  stripe_refund_status: null, stripe_refund_id: null, stripe_charge_refund_event_id: null, stripe_payment_intent_id: "pi_1", platform_fee_cents: 50, platform_fee_refunded_cents: 20, platform_fee_returns: [{ id: "fr_1", amount: 20, created: 1 }], platform_fee_checked_at: "2026-12-11T00:00:00Z", ...over,
});
function client(cards: Array<Record<string, unknown>>, feeError: null | { code: string } = null) {
  const feeReads: string[] = [];
  const db = {
    from(table: string) {
      let columns = ""; const only: Record<string, unknown> = {};
      const q: Record<string, unknown> = {};
      q.select = (c: string) => { columns = c; return q; };
      q.eq = (c: string, v: unknown) => { only[c] = v; return q; };
      q.is = () => q;
      q.in = (c: string, v: unknown[]) => { only[c] = v; return q; };
      q.then = (done: (v: unknown) => unknown) => {
        if (table !== "payment_charge_attempts") return done({ data: table === "payment_refunds" && cards.length ? [{ id: "r1", stripe_refund_id: "re_1", appointment_id: VISIT, attempt_id: "att-1", amount_cents: 4000, currency: cards[0].currency, status: "succeeded", legacy: false, kind: "payment_reversal" }] : [], error: null });
        const fee = columns.includes("platform_fee");
        if (fee) feeReads.push(columns);
        if (fee && feeError) return done({ data: null, error: feeError });
        const reason = only.charge_reason;
        const asked = columns.split(", ");
        return done({ data: cards.map((c) => Object.fromEntries(Object.entries(c).filter(([k]) => asked.includes(k)))).filter((c) => reason === undefined || (Array.isArray(reason) ? reason.includes(c.charge_reason) : reason === c.charge_reason)), error: null });
      };
      return q;
    },
  };
  return { db: db as never, feeReads };
}
async function statement(cards: Array<Record<string, unknown>>, currency: "usd" | "cad" = "usd", options = { references: true, platformFees: true }) {
  const { db, feeReads } = client(cards);
  const money = await readMoneyForAppointments(db, "st-1", [VISIT], options);
  if (!money.ok) throw new Error("read failed");
  return { feeReads, st: buildStatement({ studioCurrency: currency, appointments: [{ id: VISIT, practitionerId: null, startsAt: "2026-12-10T15:00:00.000Z" }], cardRows: money.cardRows, settlementRows: money.settlementRows, legacyFeeRows: money.legacyFeeRows }) };
}
const visits = new Map([[VISIT, { localDate: "2026-12-10", clientName: "Ada L", serviceName: "Electrolysis" }]]);
function screen(st: Awaited<ReturnType<typeof statement>>["st"]) {
  const view = {
    access: "granted", ok: true, statement: st, month: "2026-12", label: "December 2026", timezone: "America/New_York", startLocal: "2026-12-01", endLocalExclusive: "2027-01-01", practitionerNames: {}, noPaymentVisits: [], settlementQuotes: {},
    visitInfo: { [VISIT]: { clientId: "c1", clientName: "Ada L", serviceName: "Electrolysis", minutes: 30 } },
  };
  return renderToStaticMarkup(createElement(StatementView, { view: view as never, currency: "usd", format: (c: number) => `$${(c / 100).toFixed(2)}` }));
}

describe("the owner's statement and exports show the platform fee and change no amount", () => {
  it("the payment stays $100.00; the fee and the part returned sit beside it", async () => {
    const { st } = await statement([card()]);
    expect(st.all.collectedCents).toBe(10000);
    expect(st.all.kinds.refunded_partial.cents).toBe(4000);
    expect(st.visits[0].lines.filter((l) => l.platformFee).map((l) => [l.cents, l.platformFee])).toEqual([[10000, { cents: 50, returnedCents: 20, returnedForDisputesCents: 0 }]]);
  });
  it("a fee returned after a lost dispute is told apart from one returned after a refund; the payment and the disputed money stay as they are", async () => {
    const { st } = await statement([card({ platform_fee_refunded_cents: 50, platform_fee_returns: [{ id: "fr_1", amount: 20, created: 1 }, { id: "fr_2", amount: 30, created: 2, dispute: "dp_1" }] })]);
    expect(st.all.collectedCents).toBe(10000);
    expect(st.visits[0].lines.find((l) => l.platformFee)?.platformFee).toEqual({ cents: 50, returnedCents: 50, returnedForDisputesCents: 30 });
    const html = screen(st);
    expect(html).toMatch(/Hone transaction fee: \$0\.50, \$0\.50 returned to you, \$0\.30 of it after a lost payment dispute/);
    expect(html).toContain("Money lost in a payment dispute is not taken off here. See it in Stripe.");
  });
  it("QuickBooks and accountant files get their columns on the payment row only", async () => {
    const rows = quickbooksRows((await statement([card()])).st, visits);
    const csv = quickbooksCsv(rows, "usd", "MM/DD/YYYY").trim().split("\r\n");
    expect(csv[0]).toBe([...QUICKBOOKS_COLUMNS, "Hone transaction fee", "Hone transaction fee returned", "Hone transaction fee note"].join(","));
    expect(csv[1]).toMatch(/,100\.00,.*,USD,0\.50,0\.20,$/);
    expect(csv[2]).toMatch(/,-40\.00,.*,USD,,,$/);
    expect(paymentsCsv(rows, "usd")).toMatch(/Hone transaction fee,Hone transaction fee returned/);
  });
  it("a Canadian studio with the fee gets the same columns, in CAD", async () => {
    const rows = quickbooksRows((await statement([card({ currency: "cad" })], "cad")).st, visits);
    expect(quickbooksCsv(rows, "cad", "DD/MM/YYYY").split("\r\n")[1]).toMatch(/,100\.00,.*,CAD,0\.50,0\.20,$/);
  });
  describe("a payment whose fee was not compared with Stripe yet: what was returned is unknown, never zero", () => {
    // Before the first comparison there is no figure; after a new refund the old one no longer counts.
    it.each([null, 20])("recorded before: %s", async (before) => {
      const { st } = await statement([card({ platform_fee_refunded_cents: before, platform_fee_checked_at: null })]);
      const html = screen(st);
      expect(html).toMatch(/Hone transaction fee: \$0\.50\. What was returned to you is not known yet/);
      expect(html).toContain("Hone transaction fee, before anything returned: $0.50. What was returned is not known yet for 1 payment.");
      expect(html).not.toContain("less what was returned");
      const rows = quickbooksRows(st, visits);
      expect(quickbooksCsv(rows, "usd", "MM/DD/YYYY").split("\r\n")[1]).toMatch(/,0\.50,,What Hone returned is not known yet$/);
      expect(paymentsCsv(rows, "usd").split(/\r?\n/)[1]).toMatch(/,0\.50,,What Hone returned is not known yet$/);
    });
  });
  it("the QuickBooks form speaks of this file only: Books can hold Stripe's fee", () => {
    expect(QUICKBOOKS_EXPORT_HINT).toContain("This file does not include Stripe's fee, so that column is blank.");
  });
  it("fee not enabled: the file has the columns it always had", async () => {
    const { st } = await statement([card({ currency: "cad", platform_fee_cents: null, platform_fee_refunded_cents: null })], "cad");
    const rows = quickbooksRows(st, visits);
    expect(quickbooksCsv(rows, "cad", "DD/MM/YYYY").split("\r\n")[0]).toBe(QUICKBOOKS_COLUMNS.join(","));
    expect(paymentsCsv(rows, "cad").split(/\r?\n/)[0]).toBe("Date,Type,Amount,Service,Method,Reference,Currency");
  });
  it("a failed payment and a test payment show no fee", async () => {
    for (const over of [{ status: "failed" }, { stripe_livemode: false }]) {
      const { st } = await statement([card(over)]);
      expect(st.visits.flatMap((v) => v.lines).some((l) => l.platformFee)).toBe(false);
    }
  });
  it("client statements and analytics do not ask for it", async () => {
    const { st, feeReads } = await statement([card()], "usd", { references: true, platformFees: false });
    expect(feeReads).toEqual([]);
    expect(JSON.stringify(st)).not.toContain("platformFee");
  });
  it("the fee adds no read of its own, and before migration 0597 the statement is what it was", async () => {
    const now = client([card()]);
    await readMoneyForAppointments(now.db, "st-1", [VISIT], { platformFees: true });
    const old = client([card({ platform_fee_cents: undefined, platform_fee_refunded_cents: undefined, platform_fee_returns: undefined, platform_fee_checked_at: undefined })], { code: "42703" });
    const read = await readMoneyForAppointments(old.db, "st-1", [VISIT], { platformFees: true });
    const plain = await readMoneyForAppointments(client([card({ platform_fee_cents: undefined, platform_fee_refunded_cents: undefined, platform_fee_returns: undefined, platform_fee_checked_at: undefined })]).db, "st-1", [VISIT]);
    expect(now.feeReads).toHaveLength(1);
    expect(now.feeReads[0]).toMatch(/^id, charge_reason, status, .*, platform_fee_cents, platform_fee_refunded_cents, platform_fee_returns, platform_fee_checked_at$/);
    expect(read).toEqual(plain);
    expect(read.ok).toBe(true);
  });
  it("on screen: beside the payment, and one line for the month", async () => {
    const { st } = await statement([card()]);
    const html = screen(st);
    expect(html).not.toContain("payment dispute");
    expect(html).toMatch(/Hone transaction fee: \$0\.50, \$0\.20 returned to you/);
    expect(html).toMatch(/Hone transaction fee, less what was returned: \$0\.30\./);
    expect(html).toContain("Your studio pays this fee, not your clients");
  });
});
