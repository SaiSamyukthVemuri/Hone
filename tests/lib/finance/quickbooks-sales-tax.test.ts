import { describe, expect, it } from "vitest";
import {
  SALES_TAX_COLUMNS,
  formatTaxRate,
  salesTaxCsv,
  salesTaxCsvFileName,
  salesTaxRows,
  type SalesTaxInput,
} from "@/lib/finance/quickbooks-sales-tax";
import { QuickbooksReconciliationError } from "@/lib/finance/quickbooks-export";

const RANGE = { startLocal: "2026-03-01", endLocalInclusive: "2026-03-31" };
const visits = new Map([
  ["a1", { clientName: "Ada", serviceName: "Electrolysis" }],
  ["a2", { clientName: "Bo", serviceName: null }],
]);
const line = (o: Partial<SalesTaxInput["lines"][number]> = {}) => ({
  saleKind: "visit_bill" as const, saleId: "b1", appointmentId: "a1", inForce: true, label: "HST", rateMilliPct: 13000,
  taxDate: "2026-03-02", taxableCents: 8000, taxCents: 1040, reference: null, ...o,
});

describe("sales tax rows for the accounting export (F27-01, HON-137 steps 5-6)", () => {
  it("writes one row per recorded sale with its label and rate snapshot, net, tax and gross", () => {
    const rows = salesTaxRows({ lines: [line()], refunds: [], visits, range: RANGE });
    expect(rows).toEqual([{ localDate: "2026-03-02", type: "Sale", clientName: "Ada", serviceName: "Electrolysis", label: "HST", rateMilliPct: 13000,
      netCents: 8000, taxCents: 1040, grossCents: 9040, reference: null }]);
  });
  it("leaves out a sale that is no longer in force (a corrected settlement, a card payment that did not succeed)", () => {
    expect(salesTaxRows({ lines: [line({ inForce: false })], refunds: [], visits, range: RANGE })).toEqual([]);
  });
  it("leaves out a sale whose tax date is outside the range", () => {
    expect(salesTaxRows({ lines: [line({ taxDate: "2026-04-01" })], refunds: [], visits, range: RANGE })).toEqual([]);
  });
  it("writes a refund that reversed tax as negative net, tax and gross, with the sale's label and rate", () => {
    const rows = salesTaxRows({
      lines: [line({ taxDate: "2026-02-20" })],
      refunds: [{ appointmentId: "a1", attemptId: null, localDate: "2026-03-05", amountCents: 4520, reversedTaxCents: 520, reference: "re_1" }],
      visits, range: RANGE,
    });
    expect(rows).toEqual([{ localDate: "2026-03-05", type: "Refund", clientName: "Ada", serviceName: "Electrolysis", label: "HST", rateMilliPct: 13000,
      netCents: -4000, taxCents: -520, grossCents: -4520, reference: "re_1" }]);
  });
  it("matches a card refund to its own card sale when the visit has one", () => {
    const rows = salesTaxRows({
      lines: [line(), line({ saleKind: "charge_attempt", saleId: "c1", appointmentId: "a2", label: "GST", rateMilliPct: 5000, taxableCents: 1000, taxCents: 50 })],
      refunds: [{ appointmentId: "a2", attemptId: "c1", localDate: "2026-03-09", amountCents: 1050, reversedTaxCents: 50, reference: null }],
      visits, range: RANGE,
    });
    expect(rows.map((r) => [r.type, r.label, r.grossCents])).toEqual([["Sale", "HST", 9040], ["Sale", "GST", 1050], ["Refund", "GST", -1050]]);
  });
  it("refuses to export a refund that reversed tax with no recorded sale to reverse", () => {
    expect(() => salesTaxRows({ lines: [], refunds: [{ appointmentId: "a1", attemptId: null, localDate: "2026-03-05", amountCents: 100, reversedTaxCents: 10, reference: null }], visits, range: RANGE }))
      .toThrow(QuickbooksReconciliationError);
  });
  it("sorts by date, sales before refunds on the same day", () => {
    const rows = salesTaxRows({
      lines: [line({ saleId: "b2", taxDate: "2026-03-09" }), line({ taxDate: "2026-02-01" })],
      refunds: [{ appointmentId: "a1", attemptId: null, localDate: "2026-03-09", amountCents: 113, reversedTaxCents: 13, reference: null }],
      visits, range: RANGE,
    });
    expect(rows.map((r) => [r.localDate, r.type])).toEqual([["2026-03-09", "Sale"], ["2026-03-09", "Refund"]]);
  });
});

describe("the sales tax CSV", () => {
  it("has its own columns and file name, beside the payment exports", () => {
    expect(SALES_TAX_COLUMNS).toEqual(["Date", "Type", "Client", "Service", "Tax", "Tax rate", "Net", "Tax amount", "Gross", "Reference", "Currency"]);
    expect(salesTaxCsvFileName({ startLocal: "2026-03-01", endLocalInclusive: "2026-03-31", endLocalExclusive: "2026-04-01" })).toBe("quickbooks-sales-tax-2026-03-01-to-2026-03-31.csv");
  });
  it("writes rates without trailing zeros", () => {
    expect([13000, 9975, 5000, 7250, 1].map(formatTaxRate)).toEqual(["13%", "9.975%", "5%", "7.25%", "0.001%"]);
  });
  it("writes the rows with the studio's date format and currency", () => {
    const rows = salesTaxRows({
      lines: [line()],
      refunds: [{ appointmentId: "a1", attemptId: null, localDate: "2026-03-05", amountCents: 4520, reversedTaxCents: 520, reference: "re_1" }],
      visits, range: RANGE,
    });
    expect(salesTaxCsv(rows, "cad", "DD/MM/YYYY")).toBe(
      "Date,Type,Client,Service,Tax,Tax rate,Net,Tax amount,Gross,Reference,Currency\r\n" +
      "02/03/2026,Sale,Ada,Electrolysis,HST,13%,80.00,10.40,90.40,,CAD\r\n" +
      "05/03/2026,Refund,Ada,Electrolysis,HST,13%,-40.00,-5.20,-45.20,re_1,CAD\r\n",
    );
  });
});
