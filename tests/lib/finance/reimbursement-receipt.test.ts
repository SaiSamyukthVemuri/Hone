import { describe, expect, it } from "vitest";
import type { StatementMoneyLine } from "@/lib/finance/statement";
import { buildReimbursementReceipt, receiptTaxRegistrations, receiptTotals, resolveReimbursementRange, type VisitSale } from "@/lib/finance/reimbursement-receipt";
import { buildStatementDocument, type DocumentVisitInput, type FeeItemInput } from "@/lib/finance/statement-document";

const line = (kind: StatementMoneyLine["kind"], cents: number | null): StatementMoneyLine => ({ kind, cents, source: "settlement" });
const visit = (id: string, over: Partial<DocumentVisitInput> = {}): DocumentVisitInput => ({
  appointmentId: id, clientId: "c1", localDate: "2026-03-10", localTime: "10:00", startsAt: `2026-03-10T15:00:00Z#${id}`,
  serviceName: "Electrolysis", scheduledMinutes: 60, practitionerId: "p1", practitionerName: "Practitioner One",
  feeCandidates: [{ source: "settlement_quote", cents: 10000 }], lines: [line("collected_cash", 10000)], ...over,
});
const RANGE = { startLocal: "2026-01-01", endLocalInclusive: "2026-12-31" };

function receipt(visits: DocumentVisitInput[], opts: { feeItems?: FeeItemInput[]; sales?: Record<string, Omit<VisitSale, "registration"> & { registration?: string }>; range?: typeof RANGE } = {}) {
  const range = opts.range ?? RANGE;
  const built = buildStatementDocument({
    studioId: "s1", identity: { studioName: "Studio One", legalEntityName: null, address: null, contactEmail: null }, client: { id: "c1", name: "Ada" },
    scope: { kind: "range", ...range }, currency: "cad", preparedOn: "2026-12-22", visits, feeItems: opts.feeItems,
  });
  if (!built.ok) throw new Error(built.error);
  return buildReimbursementReceipt({
    document: built.document, range, sales: new Map(Object.entries(opts.sales ?? {}).map(([id, s]) => [id, { registration: null, ...s }])),
    records: new Map(visits.map((v) => [v.appointmentId, { serviceName: v.serviceName, practitioners: [{ id: "p1", name: "Practitioner One" }] }])),
    studio: { name: "Studio One", legalName: null, address: null, contactEmail: null }, client: { id: "c1", documentName: "Ada Legal", dateOfBirth: null },
  });
}
const why = (v: DocumentVisitInput) => {
  const r = receipt([v]);
  expect(r.visits).toEqual([]);
  return r.leftOut.map((x) => x.why);
};

describe("which visits an insurer receipt lists", () => {
  it("lists a completed, paid visit with its service, practitioner, payments and amount", () => {
    const r = receipt([visit("a1", { lines: [line("collected_card_session", 6000), line("collected_e_transfer", 4000)] })]);
    expect(r.leftOut).toEqual([]);
    expect(r.visits).toMatchObject([{ serviceName: "Electrolysis", practitioners: [{ id: "p1", name: "Practitioner One" }], bookedMinutes: 60, paidCents: 10000, payments: [{ label: "Card", cents: 6000 }, { label: "E-transfer", cents: 4000 }] }]);
  });
  it("leaves out every visit whose payment is not settled, and says why", () => {
    expect(why(visit("a1", { lines: [] }))).toEqual(["Payment not confirmed"]);
    expect(why(visit("a1", { lines: [line("collected_cash", 10000), line("unresolved", null)] }))).toEqual(["Payment not confirmed"]);
    expect(why(visit("a1", { lines: [line("collected_cash", 10000), line("other_currency", null)] }))).toEqual(["Payment not confirmed"]);
    expect(why(visit("a1", { lines: [line("collected_cash", 4000)] }))).toEqual(["Payment not confirmed"]);
    expect(why(visit("a1", { lines: [line("collected_cash", 4000), line("still_owes_note", null)] }))).toEqual(["Not fully paid"]);
    expect(why(visit("a1", { lines: [line("waived", 10000)] }))).toEqual(["Nothing was paid"]);
    expect(why(visit("a1", { lines: [], feeCandidates: [{ source: "settlement_quote", cents: 0 }] }))).toEqual(["Nothing was paid"]);
    expect(why(visit("a1", { serviceName: null }))).toEqual(["No service recorded"]);
  });
  it("never lists money that went back to the client", () => {
    expect(why(visit("a1", { lines: [line("refunded_card_session", 10000)] }))).toEqual(["Refunded"]);
    expect(why(visit("a1", { lines: [line("collected_cash", 10000), line("refunded_partial", 10000)] }))).toEqual(["Refunded"]);
    const part = receipt([visit("a1", { lines: [line("collected_cash", 10000), line("refunded_partial", 2500)] })]);
    expect(part.visits).toMatchObject([{ paidCents: 7500, refundedCents: 2500 }]);
    const again = receipt([visit("a1", { lines: [line("refunded_card_session", 10000), line("collected_cash", 10000)] })]);
    expect(again.visits).toMatchObject([{ paidCents: 10000, earlierRefundCents: 10000, payments: [{ label: "Cash", cents: 10000 }] }]);
  });
  it("never presents a cancellation or no-show fee as treatment", () => {
    expect(why(visit("a1", { lines: [line("collected_cash", 10000), line("collected_card_fee", 5000)] }))).toEqual(["Includes a cancellation or no-show fee"]);
    const fee: FeeItemInput = { appointmentId: "f1", clientId: "c1", localDate: "2026-04-01", startsAt: "2026-04-01T15:00:00Z", reason: "no_show_fee", feeCandidates: [{ source: "card_attempt", cents: 5000 }], lines: [line("collected_card_fee", 5000)] };
    const r = receipt([visit("a1")], { feeItems: [fee] });
    expect(receiptTotals(r.visits).paidCents).toBe(10000);
    expect(r.leftOut).toEqual([{ appointmentId: "f1", localDate: "2026-04-01", why: "No-show fee" }]);
  });
  it("lists treatment paid separately from a fee that was refunded in full, and does not count the fee", () => {
    const r = receipt([visit("a1", { lines: [line("refunded_card_fee", 5000), line("collected_cash", 11300)] })], { sales: { a1: { totalCents: 11300, taxCents: 1300 } } });
    expect(r.leftOut).toEqual([]);
    expect(r.visits).toMatchObject([{ paidCents: 11300, refundedCents: 0, earlierRefundCents: 0, taxCents: 1300, payments: [{ label: "Cash", cents: 11300 }] }]);
    const partly = receipt([visit("a1", { lines: [line("refunded_card_fee", 5000), line("collected_cash", 11300), line("refunded_partial", 1300)] })], { sales: { a1: { totalCents: 10000, taxCents: 1300 } } });
    expect(partly.visits).toMatchObject([{ paidCents: 10000, refundedCents: 1300, taxCents: null }]);
    expect(why(visit("a1", { lines: [line("refunded_card_fee", 5000)] }))).toEqual(["Payment not confirmed"]);
    expect(why(visit("a1", { lines: [line("collected_cash", 10000), line("collected_card_fee", 5000), line("refunded_card_fee", 5000)] }))).toEqual(["Includes a cancellation or no-show fee"]);
  });
  it("shows a waived part instead of hiding it", () => {
    expect(receipt([visit("a1", { lines: [line("collected_cash", 7000), line("waived", 3000)] })]).visits).toMatchObject([{ paidCents: 7000, waivedCents: 3000 }]);
  });
  it("keeps to the chosen dates, both ends included", () => {
    const dates = ["2026-02-28", "2026-03-01", "2026-03-31", "2026-04-01"].map((d) => visit(d, { localDate: d }));
    expect(receipt(dates, { range: { startLocal: "2026-03-01", endLocalInclusive: "2026-03-31" } }).visits.map((v) => v.localDate)).toEqual(["2026-03-01", "2026-03-31"]);
  });
});

describe("tax on the receipt", () => {
  const taxed = visit("a1", { lines: [line("collected_cash", 11300)] });
  it("shows recorded tax only when it belongs to exactly the amount paid", () => {
    expect(receipt([taxed], { sales: { a1: { totalCents: 11300, taxCents: 1300 } } }).visits[0].taxCents).toBe(1300);
    expect(receipt([taxed], { sales: { a1: { totalCents: 22600, taxCents: 2600 } } }).visits[0].taxCents).toBeNull();
    expect(receipt([taxed]).visits[0].taxCents).toBeNull();
    expect(receipt([visit("a1", { lines: [line("collected_cash", 11300), line("refunded_partial", 1300)] })], { sales: { a1: { totalCents: 10000, taxCents: 1300 } } }).visits[0].taxCents).toBeNull();
  });
  it("gives a registration number only beside tax that is shown", () => {
    const two = [taxed, visit("a2", { lines: [line("collected_cash", 11300)] })];
    const sale = { totalCents: 11300, taxCents: 1300, registration: "TX-871" };
    expect(receiptTaxRegistrations(receipt(two, { sales: { a1: sale, a2: sale } }).visits)).toEqual(["TX-871"]);
    expect(receiptTaxRegistrations(receipt(two, { sales: { a1: { ...sale, taxCents: 0 }, a2: { ...sale, totalCents: 22600 } } }).visits)).toEqual([]);
  });
  it("gives no tax total while any visit's tax is unknown", () => {
    const two = [taxed, visit("a2", { lines: [line("collected_cash", 11300)] })];
    const known = { totalCents: 11300, taxCents: 1300 };
    expect(receiptTotals(receipt(two, { sales: { a1: known, a2: known } }).visits)).toEqual({ paidCents: 22600, taxCents: 2600 });
    expect(receiptTotals(receipt(two, { sales: { a1: known } }).visits)).toEqual({ paidCents: 22600, taxCents: null });
    expect(receiptTotals([])).toEqual({ paidCents: 0, taxCents: null });
  });
});

describe("the dates asked for", () => {
  it("starts with this year to today", () => {
    expect(resolveReimbursementRange(undefined, undefined, "2026-12-22")).toEqual({ ok: true, range: { startLocal: "2026-01-01", endLocalInclusive: "2026-12-22" } });
  });
  it("refuses a missing, impossible, reversed, repeated or future date", () => {
    for (const [from, to] of [["2026-01-01", undefined], [undefined, "2026-01-01"], ["2026-02-30", "2026-03-01"], ["2026-03-02", "2026-03-01"], ["2026-01-01", "2026-12-23"], [["2026-01-01"], "2026-02-01"], ["", ""]] as const) {
      expect(resolveReimbursementRange(from as string, to as string, "2026-12-22").ok, `${from} ${to}`).toBe(false);
    }
  });
});
