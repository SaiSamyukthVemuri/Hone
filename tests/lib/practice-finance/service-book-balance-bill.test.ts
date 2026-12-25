import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CA, NOW, STUDIO, US, fakeSupabase, syntheticMonth, type Region, type Row, type Rows } from "../finance/fixtures/synthetic-month";

const h = vi.hoisted(() => ({ rows: {} as Rows }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fakeSupabase(() => h.rows) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => fakeSupabase(() => h.rows) }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => true }));

import { loadOverview } from "@/lib/business-analytics/server/overview-read";
import { buildMoneySteps } from "@/lib/practice-finance/money-steps";
import { readRevenueBook } from "@/lib/practice-finance/repository";
import { revenueForPeriod } from "@/lib/practice-finance/revenue";
import { recordedValue } from "@/lib/practice-finance/service-book";
import { loadServiceBook } from "@/lib/practice-finance/service-book-read";

const owner = { id: "p1", role: "owner" };
const NOVEMBER = { start: "2026-11-01", end: "2026-11-30" };
const db = () => fakeSupabase(() => h.rows) as never;

type Later = "cash" | "transfer_waiting" | "refunded" | "price_reduced" | "voided";

// 0622: a first payment of 50.00 on a fee of 100.00, then a bill for the rest that names the first record.
function visitWithBalance(r: Region, later: Later, first = { paid: 5000, tax: r.rate ? 575 : 0 }) {
  h.rows = syntheticMonth(r, []);
  const taxed = r.rate > 0;
  const base = { studio_id: STUDIO, currency: r.currency };
  const tax = (cents: number, subtotal: number) => (taxed ? { tax_settings_id: "t1", tax_date: "2026-11-10", subtotal_cents: subtotal, tax_cents: cents } : { tax_settings_id: null, tax_date: null, subtotal_cents: null, tax_cents: null });
  const line = (kind: string, id: string, cents: number) => { if (taxed) h.rows.sale_tax_lines.push({ id: "tl-" + id, studio_id: STUDIO, sale_kind: kind, sale_id: id, label: "HST", rate_milli_pct: r.rate, tax_cents: cents }); };
  const bill = (id: string, subtotal: number, taxCents: number, over: Row = {}) => {
    h.rows.visit_bills.push({ ...base, id, appointment_id: "v1", total_cents: subtotal + taxCents, superseded_at: null, supersedes_id: null, opening_settlement_id: "s1", ...tax(taxCents, subtotal), ...over });
    line("visit_bill", id, taxCents);
  };
  h.rows.clients.push({ id: "c1", studio_id: STUDIO, name: "Client One", preferred_name: null, archived_at: null });
  h.rows.appointments.push({ id: "v1", studio_id: STUDIO, client_id: "c1", status: "completed", starts_at: "2026-11-17T15:00:00.000Z", ends_at: "2026-11-17T16:00:00.000Z", created_at: "2026-10-20T12:00:00.000Z", cancelled_at: null, cancellation_reason: null, practitioner_id: "p1", service_id: "taxable", duration_minutes: 60, referral_source: null, clients: { name: "Client One", preferred_name: null }, service: { name: "Electrolysis", price_cents: 10000 } });
  h.rows.appointment_settlements.push({ ...base, id: "s1", appointment_id: "v1", method: "paid_cash", amount_cents: first.paid, quoted_amount_cents: 10000, superseded_at: null, recorded_at: "2026-11-17T16:00:00.000Z", ...tax(first.tax, first.paid - first.tax) });
  line("settlement", "s1", first.tax);
  const restTax = (taxed ? 1300 : 0) - first.tax;
  const rest = 10000 - (first.paid - first.tax);
  const reducedTax = taxed ? 130 : 0;
  if (later === "price_reduced") {
    bill("b1", rest, restTax, { superseded_at: "2026-11-20T12:00:00.000Z" });
    bill("b2", rest - 1000, restTax - reducedTax, { supersedes_id: "b1" });
  } else bill("b1", rest, restTax);
  h.rows.visit_external_payments.push({ ...base, id: "x1", appointment_id: "v1", method: later === "cash" ? "paid_cash" : "paid_e_transfer", amount_cents: rest + restTax, state: later === "voided" ? "voided" : later === "transfer_waiting" ? "pending_confirmation" : "confirmed", recorded_at: "2026-11-18T12:00:00.000Z" });
  const refund = (cents: number, kind: string) => h.rows.payment_refunds.push({ ...base, id: "r1", appointment_id: "v1", attempt_id: null, external_payment_id: "x1", stripe_refund_id: null, amount_cents: cents, status: "succeeded", legacy: false, kind, reversed_tax_cents: null, requested_at: "2026-11-20T12:00:00.000Z" });
  if (later === "refunded") refund(rest + restTax, "payment_reversal");
  if (later === "price_reduced") refund(1000 + reducedTax, "price_reduction");
}

const studioOf = (r: Region) => ({ id: STUDIO, name: "Synthetic", timezone: r.timezone }) as never;
async function bookOf(r: Region) {
  const book = await loadServiceBook({ practitioner: owner, studio: studioOf(r) } as never, r.currency, NOVEMBER, NOW, db());
  if (!book.ok) throw new Error("book not available");
  return book;
}

async function read(r: Region) {
  const studio = studioOf(r);
  const book = await bookOf(r);
  const overview = await loadOverview(owner, studio, r.currency, { period: "custom", from: NOVEMBER.start, to: NOVEMBER.end } as never, { strict: false, appointmentReads: "separate", clients: { sort: "spend", chip: "all", page: 1 } } as never, NOW, db());
  const a = (overview as unknown as { view: { serviceValue: { value: { withEvidenceCents: number; withEvidenceVisits: number; missingVisits: number } } } }).view.serviceValue.value;
  const revenue = revenueForPeriod(await readRevenueBook({ practitioner: owner, studio }, r.currency, ["2026-11"], db()), NOVEMBER);
  if (!revenue.ok) throw new Error("revenue not available");
  const net = revenue.totals.netCollectedCents;
  return {
    recorded: book.book.visits[0]!.recorded,
    value: recordedValue(book.book.visits),
    analytics: { cents: a.withEvidenceCents, visits: a.withEvidenceVisits, missing: a.missingVisits },
    net, steps: buildMoneySteps({ visits: book.book.visits, entries: revenue.entries, netCollectedCents: net }),
  };
}

beforeEach(() => { vi.useFakeTimers({ now: NOW, toFake: ["Date"] }); });
afterEach(() => { vi.useRealTimers(); });

describe.each([["with 13% tax", CA, 1300, 11300], ["without tax", US, 0, 10000]] as const)("a visit whose balance has its own bill, %s", (_name, region, tax, due) => {
  it.each([
    ["the balance paid in cash", "cash", 10000, tax, due],
    ["the balance sent by e-transfer and not confirmed", "transfer_waiting", 10000, tax, 5000],
    ["the balance refunded", "refunded", 10000, tax, 5000],
    ["the balance payment voided", "voided", 10000, tax, 5000],
    ["the price reduced by 10.00 afterwards", "price_reduced", 9000, tax * 0.9, due * 0.9],
  ] as const)("Books keep one price for the whole visit and agree with Analytics: %s", async (_case, later, priceCents, taxCents, net) => {
    visitWithBalance(region, later);
    const out = await read(region);
    expect(out.recorded).toEqual({ basis: "visit_bill", priceCents, taxCents });
    expect(out.value).toEqual({ cents: priceCents + taxCents, visits: 1, missing: 0 });
    expect(out.value).toEqual(out.analytics);
    expect(out.net).toBe(net);
    expect(out.steps.unexplained).toEqual({ cents: 0, rows: 0 });
    expect(out.steps.steps.at(-1)!.runningCents).toBe(net);
  });

  it("a first payment too small to carry tax still leaves the whole tax on the visit", async () => {
    visitWithBalance(region, "cash", { paid: 1, tax: 0 });
    expect((await read(region)).recorded).toEqual({ basis: "visit_bill", priceCents: 10000, taxCents: tax });
  });

  it("a bill that names a record Books cannot find gives no price instead of the balance alone", async () => {
    visitWithBalance(region, "cash");
    h.rows.appointment_settlements = [];
    expect((await bookOf(region)).book.visits[0]!.recorded).toEqual({ basis: null, reason: "unreadable" });
  });
});
