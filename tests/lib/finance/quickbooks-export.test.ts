import { describe, expect, it } from "vitest";

import { buildStatement, type StatementCardRow, type StatementSettlementRow } from "@/lib/finance/statement";
import {
  parseQuickbooksRange,
  QUICKBOOKS_COLUMNS,
  quickbooksCsv,
  quickbooksCsvFileName,
  quickbooksDateFormat,
  QuickbooksReconciliationError,
  quickbooksRows,
  quickbooksTotalsFromStatement,
  type QuickbooksVisit,
} from "@/lib/finance/quickbooks-export";

const card = (appointmentId: string, cents: number, over: Partial<StatementCardRow> = {}): StatementCardRow => ({
  appointmentId,
  chargeReason: "session_payment",
  status: "succeeded",
  amountCents: cents,
  currency: "usd",
  refundStatus: null,
  refundAmountCents: null,
  providerRefundStatus: null,
  stripeRefundId: null,
  cumulativeFullRefundVerified: false,
  stripeLivemode: true,
  reference: `pi_${appointmentId}`,
  ...over,
});
const fullyRefunded = (appointmentId: string, cents: number) =>
  card(appointmentId, cents, { refundStatus: "succeeded", refundAmountCents: cents, providerRefundStatus: "succeeded", stripeRefundId: "re_1", cumulativeFullRefundVerified: true, refundReference: "re_1" });
const settle = (appointmentId: string, method: string, cents: number | null, over: Partial<StatementSettlementRow> = {}): StatementSettlementRow => ({
  appointmentId,
  method,
  amountCents: cents,
  currency: "usd",
  reference: `ref-${appointmentId}-${method}`,
  ...over,
});
const appt = (id: string, startsAt: string) => ({ id, practitionerId: null, startsAt });
const info = (localDate: string, clientName = "Ada L", serviceName: string | null = "Electrolysis"): QuickbooksVisit => ({ localDate, clientName, serviceName });

function mixedMonth() {
  const statement = buildStatement({
    studioCurrency: "usd",
    appointments: [appt("a1", "2026-03-02T15:00:00Z"), appt("a2", "2026-03-03T15:00:00Z"), appt("a3", "2026-03-04T15:00:00Z"), appt("a4", "2026-03-05T15:00:00Z"), appt("a5", "2026-03-06T15:00:00Z")],
    cardRows: [
      card("a1", 9000),
      fullyRefunded("a2", 8000),
      card("a3", 5000),
      card("a5", 1500, { currency: "cad" }),
      card("a5", 1200, { status: "failed" }),
      card("a4", 2500, { chargeReason: "no_show_fee" }),
    ],
    settlementRows: [
      settle("a3", "partial_refund", 2000, { via: "card", reference: "re_partial" }),
      settle("a4", "paid_cash", 4500),
      settle("a4", "paid_e_transfer", 3000),
      settle("a4", "paid_other_external", 1000),
      settle("a4", "partial_refund", 1000, { via: "e_transfer", reference: "ext-refund" }),
      settle("a1", "waived", 500),
      settle("a1", "still_owes", null),
      settle("a1", "refund_in_flight", 700, { pendingCents: 700 }),
      settle("a1", "paid_cash", 0),
    ],
    legacyFeeRows: [{ appointmentId: "a5", status: "succeeded", amountCents: 4000, currency: "usd", stripeLivemode: true }],
  });
  const visits = new Map<string, QuickbooksVisit>([
    ["a1", info("2026-03-02")],
    ["a2", info("2026-03-03", "Grace H")],
    ["a3", info("2026-03-04")],
    ["a4", info("2026-03-05", "Ada L", null)],
    ["a5", info("2026-03-06")],
  ]);
  return { statement, visits };
}

describe("rows: every payment and every refund, nothing else", () => {
  it("one signed row per payment and per refund, with method and reference", () => {
    const { statement, visits } = mixedMonth();
    const rows = quickbooksRows(statement, visits);
    expect(rows.map((r) => [r.localDate, r.type, r.cents, r.method, r.reference])).toEqual([
      ["2026-03-02", "Payment", 9000, "card", "pi_a1"],
      ["2026-03-03", "Payment", 8000, "card", "pi_a2"],
      ["2026-03-03", "Refund", -8000, "card", "re_1"],
      ["2026-03-04", "Payment", 5000, "card", "pi_a3"],
      ["2026-03-04", "Refund", -2000, "card", "re_partial"],
      ["2026-03-05", "Payment", 2500, "card", "pi_a4"],
      ["2026-03-05", "Payment", 4500, "cash", "ref-a4-paid_cash"],
      ["2026-03-05", "Payment", 3000, "e_transfer", "ref-a4-paid_e_transfer"],
      ["2026-03-05", "Payment", 1000, "other", "ref-a4-paid_other_external"],
      ["2026-03-05", "Refund", -1000, "e_transfer", "ext-refund"],
    ]);
  });
  it("waived amounts, still-owes notes, refunds in flight, other currencies, failed charges, unresolved legacy fees and zero amounts are left out", () => {
    const { statement, visits } = mixedMonth();
    const rows = quickbooksRows(statement, visits);
    expect(rows.some((r) => r.cents === 500 || r.cents === -500)).toBe(false);
    expect(rows.some((r) => Math.abs(r.cents) === 700 || r.cents === 1500 || r.cents === 1200 || r.cents === 4000 || r.cents === 0)).toBe(false);
    expect(rows.some((r) => r.localDate === "2026-03-06")).toBe(false);
  });
  it("a refund whose method is not known is 'other', never guessed as card", () => {
    const statement = buildStatement({ studioCurrency: "usd", appointments: [appt("a1", "2026-03-02T15:00:00Z")], cardRows: [], settlementRows: [settle("a1", "paid_cash", 3000), settle("a1", "partial_refund", 1000, { via: undefined })], legacyFeeRows: [] });
    const rows = quickbooksRows(statement, new Map([["a1", info("2026-03-02")]]));
    expect(rows.find((r) => r.type === "Refund")?.method).toBe("other");
  });
});

describe("reconciliation with Statements for the same range", () => {
  it("payments = Statements' collected + card payments refunded in full; refunds = everything Statements counts as refunded; net = collected - partial refunds", () => {
    const { statement, visits } = mixedMonth();
    const rows = quickbooksRows(statement, visits);
    const k = statement.all.kinds;
    const pay = rows.filter((r) => r.cents > 0).reduce((n, r) => n + r.cents, 0);
    const ref = rows.filter((r) => r.cents < 0).reduce((n, r) => n + r.cents, 0);
    expect(pay).toBe(statement.all.collectedCents + k.refunded_card_session.cents + k.refunded_card_fee.cents);
    expect(ref).toBe(-(k.refunded_card_session.cents + k.refunded_card_fee.cents + k.refunded_partial.cents));
    expect(pay + ref).toBe(statement.all.collectedCents - k.refunded_partial.cents);
    expect(quickbooksTotalsFromStatement(statement.all)).toEqual({ paymentsCents: pay, refundsCents: ref, netCents: pay + ref });
    expect({ pay, ref }).toEqual({ pay: 9000 + 8000 + 5000 + 2500 + 4500 + 3000 + 1000, ref: -(8000 + 2000 + 1000) });
  });
  it("a file that would not reconcile is refused, not written", () => {
    const { statement, visits } = mixedMonth();
    const tampered = { ...statement, all: { ...statement.all, collectedCents: statement.all.collectedCents + 1 } };
    expect(() => quickbooksRows(tampered, visits)).toThrow(QuickbooksReconciliationError);
    const missing = new Map(visits);
    missing.delete("a3");
    expect(() => quickbooksRows(statement, missing)).toThrow(QuickbooksReconciliationError);
  });
});

describe("the CSV file", () => {
  it("starts with QuickBooks' Date, Description, Amount, has no byte-order mark, and writes dd/mm/yyyy dates and signed decimal amounts", () => {
    const { statement, visits } = mixedMonth();
    const csv = quickbooksCsv(quickbooksRows(statement, visits), "usd", "DD/MM/YYYY");
    const lines = csv.split("\r\n");
    expect(csv.charCodeAt(0)).toBe("D".charCodeAt(0));
    expect(lines[0]).toBe("Date,Description,Amount,Client,Service,Method,Stripe fee,Reference,Currency");
    expect(lines[0]).toBe(QUICKBOOKS_COLUMNS.join(","));
    expect(lines[1]).toBe("02/03/2026,Payment - Ada L - Electrolysis,90.00,Ada L,Electrolysis,Card,,pi_a1,USD");
    expect(lines[3]).toBe("03/03/2026,Refund - Grace H - Electrolysis,-80.00,Grace H,Electrolysis,Card,,re_1,USD");
    expect(lines[7]).toBe("05/03/2026,Payment - Ada L,45.00,Ada L,,Cash,,ref-a4-paid_cash,USD");
    expect(lines.at(-1)).toBe("");
    expect(lines).toHaveLength(12);
  });
  it("dates follow the studio's country: a US studio gets MM/DD/YYYY, any other DD/MM/YYYY, so 3 April is never read as 4 March", () => {
    expect(quickbooksDateFormat("US")).toBe("MM/DD/YYYY");
    expect(quickbooksDateFormat("CA")).toBe("DD/MM/YYYY");
    expect(quickbooksDateFormat(null)).toBe("DD/MM/YYYY");
    const statement = buildStatement({ studioCurrency: "usd", appointments: [appt("a1", "2026-04-03T15:00:00Z")], cardRows: [], settlementRows: [settle("a1", "paid_cash", 1000)], legacyFeeRows: [] });
    const rows = quickbooksRows(statement, new Map([["a1", info("2026-04-03")]]));
    const dateOf = (format: "MM/DD/YYYY" | "DD/MM/YYYY") => quickbooksCsv(rows, "usd", format).split("\r\n")[1].split(",")[0];
    expect(dateOf(quickbooksDateFormat("US"))).toBe("04/03/2026");
    expect(dateOf(quickbooksDateFormat("CA"))).toBe("03/04/2026");
  });
  it("the Stripe fee column is always blank: Hone does not store Stripe's processing fee", () => {
    const { statement, visits } = mixedMonth();
    const body = quickbooksCsv(quickbooksRows(statement, visits), "usd", "MM/DD/YYYY").split("\r\n").slice(1, -1);
    const at = QUICKBOOKS_COLUMNS.indexOf("Stripe fee");
    for (const line of body) expect(line.split(",")[at]).toBe("");
  });
  it("carries no contact details and no clinical data: only the client display name and service name", () => {
    expect(QUICKBOOKS_COLUMNS.join(" ")).not.toMatch(/email|phone|address|note|birth|treatment|chart/i);
  });
  it("formula injection: a client or service name that starts a formula is neutralised, a negative amount is not", () => {
    const statement = buildStatement({ studioCurrency: "usd", appointments: [appt("a1", "2026-03-02T15:00:00Z")], cardRows: [], settlementRows: [settle("a1", "paid_cash", 1250), settle("a1", "partial_refund", 1250, { via: "cash", reference: "=cmd|' /C calc'!A0" })], legacyFeeRows: [] });
    const rows = quickbooksRows(statement, new Map([["a1", info("2026-03-02", '=HYPERLINK("http://x","y")', "@SUM(1)")]]));
    const [, pay, refund] = quickbooksCsv(rows, "usd", "MM/DD/YYYY").split("\r\n");
    expect(pay).toContain(`"'=HYPERLINK(""http://x"",""y"")"`);
    expect(pay).toContain(",'@SUM(1),");
    expect(pay).toContain(",12.50,");
    expect(refund).toContain(",-12.50,");
    expect(refund).not.toContain("'-12.50");
    expect(refund).toContain(`'=cmd|' /C calc'!A0`);
  });
  it("names the file for its range", () => {
    expect(quickbooksCsvFileName({ startLocal: "2026-03-01", endLocalInclusive: "2026-03-31", endLocalExclusive: "2026-04-01" })).toBe("quickbooks-payments-2026-03-01-to-2026-03-31.csv");
  });
});

describe("the date range", () => {
  it("is inclusive of both days and ends at the start of the next local day", () => {
    expect(parseQuickbooksRange("2026-03-01", "2026-03-31")).toEqual({ ok: true, range: { startLocal: "2026-03-01", endLocalInclusive: "2026-03-31", endLocalExclusive: "2026-04-01" } });
    expect(parseQuickbooksRange("2026-12-31", "2026-12-31")).toEqual({ ok: true, range: { startLocal: "2026-12-31", endLocalInclusive: "2026-12-31", endLocalExclusive: "2027-01-01" } });
  });
  it("refuses a missing, repeated, malformed, impossible, backwards or over-a-year range", () => {
    for (const [from, to] of [
      [undefined, "2026-03-31"],
      ["2026-03-01", undefined],
      [["2026-03-01", "2026-03-02"], "2026-03-31"],
      ["2026-3-1", "2026-03-31"],
      ["2026-02-30", "2026-03-31"],
      ["2026-03-31", "2026-03-01"],
      ["1999-12-31", "2000-01-02"],
      ["2025-01-01", "2026-01-02"],
    ] as const) {
      expect(parseQuickbooksRange(from as never, to as never), `${String(from)}..${String(to)}`).toEqual({ ok: false });
    }
    expect(parseQuickbooksRange("2024-01-01", "2024-12-31").ok).toBe(true);
  });
});

describe("PD-P17-02: a transaction-date export beside the visit-date one", () => {
  const TZ = "America/Toronto";
  const novemberVisits = () => {
    const statement = buildStatement({
      studioCurrency: "usd",
      appointments: [appt("t1", "2026-11-20T15:00:00Z"), appt("t2", "2026-11-21T15:00:00Z")],
      cardRows: [{ ...fullyRefunded("t2", 8000), at: "2026-11-21T15:05:00Z", refundAt: "2026-12-02T16:00:00Z" } as StatementCardRow],
      settlementRows: [
        settle("t1", "paid_cash", 10000, { at: "2026-11-20T16:05:00Z" } as Partial<StatementSettlementRow>),
        settle("t1", "partial_refund", 3000, { via: "cash", at: "2026-12-16T03:00:00Z" } as Partial<StatementSettlementRow>),
      ],
      legacyFeeRows: [],
    });
    const visits = new Map<string, QuickbooksVisit>([["t1", info("2026-11-20")], ["t2", info("2026-11-21", "Grace H")]]);
    return { statement, visits };
  };
  const shape = (rows: { localDate: string; type: string; cents: number }[]) => rows.map((r) => [r.localDate, r.type, r.cents]);
  const rowsFor = quickbooksRows as unknown as (...a: unknown[]) => { localDate: string; type: string; cents: number }[];

  it("the visit-date export is unchanged: every row carries its visit's day", () => {
    const { statement, visits } = novemberVisits();
    expect(shape(quickbooksRows(statement, visits))).toEqual([
      ["2026-11-20", "Payment", 10000],
      ["2026-11-20", "Refund", -3000],
      ["2026-11-21", "Payment", 8000],
      ["2026-11-21", "Refund", -8000],
    ]);
  });
  it("by transaction date each payment and refund carries the studio-local day it was recorded: 03:00 UTC on 16 Dec is 15 Dec in Toronto", () => {
    const { statement, visits } = novemberVisits();
    expect(shape(rowsFor(statement, visits, { dateBasis: "transaction", timezone: TZ }))).toEqual([
      ["2026-11-20", "Payment", 10000],
      ["2026-11-21", "Payment", 8000],
      ["2026-12-02", "Refund", -8000],
      ["2026-12-15", "Refund", -3000],
    ]);
  });
  it("a range keeps only the rows dated inside it, so a December refund for a November visit is in December", () => {
    const { statement, visits } = novemberVisits();
    const nov = rowsFor(statement, visits, { dateBasis: "transaction", timezone: TZ, range: { startLocal: "2026-11-01", endLocalInclusive: "2026-11-30" } });
    const dec = rowsFor(statement, visits, { dateBasis: "transaction", timezone: TZ, range: { startLocal: "2026-12-01", endLocalInclusive: "2026-12-31" } });
    expect(shape(nov)).toEqual([["2026-11-20", "Payment", 10000], ["2026-11-21", "Payment", 8000]]);
    expect(shape(dec)).toEqual([["2026-12-02", "Refund", -8000], ["2026-12-15", "Refund", -3000]]);
    const sum = (rows: { cents: number }[]) => rows.reduce((n, r) => n + r.cents, 0);
    expect(sum(nov) + sum(dec)).toBe(sum(quickbooksRows(statement, visits)));
  });
  it("a payment with no recorded time is refused by transaction date, never dated by its visit", () => {
    const statement = buildStatement({ studioCurrency: "usd", appointments: [appt("u1", "2026-11-20T15:00:00Z")], cardRows: [], settlementRows: [settle("u1", "paid_cash", 5000)], legacyFeeRows: [] });
    const visits = new Map<string, QuickbooksVisit>([["u1", info("2026-11-20")]]);
    expect(() => rowsFor(statement, visits, { dateBasis: "transaction", timezone: TZ })).toThrow(QuickbooksReconciliationError);
  });
  it("the file name says which date the rows carry; the visit-date name is kept", () => {
    const range = { startLocal: "2026-12-01", endLocalInclusive: "2026-12-31", endLocalExclusive: "2027-01-01" };
    const name = quickbooksCsvFileName as unknown as (...a: unknown[]) => string;
    expect(name(range)).toBe("quickbooks-payments-2026-12-01-to-2026-12-31.csv");
    expect(name(range, "visit")).toBe("quickbooks-payments-2026-12-01-to-2026-12-31.csv");
    expect(name(range, "transaction")).toBe("quickbooks-payments-by-transaction-date-2026-12-01-to-2026-12-31.csv");
  });
});

describe("PD-P17-02: only money that becomes a row needs a recorded time", () => {
  it("a waived amount or a still-owes note with no time does not block the transaction-date export", () => {
    const statement = buildStatement({
      studioCurrency: "usd",
      appointments: [appt("w1", "2026-11-20T15:00:00Z")],
      cardRows: [],
      settlementRows: [settle("w1", "paid_cash", 5000, { at: "2026-11-20T16:00:00Z" } as Partial<StatementSettlementRow>), settle("w1", "waived", 500), settle("w1", "still_owes", null)],
      legacyFeeRows: [],
    });
    const rows = (quickbooksRows as unknown as (...a: unknown[]) => { localDate: string; cents: number }[])(statement, new Map([["w1", info("2026-11-20")]]), { dateBasis: "transaction", timezone: "America/Toronto" });
    expect(rows.map((r) => [r.localDate, r.cents])).toEqual([["2026-11-20", 5000]]);
  });
});
