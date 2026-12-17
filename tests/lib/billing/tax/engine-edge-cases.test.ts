import { describe, expect, it } from "vitest";
import {
  computeRefundReversal,
  computeSaleTax,
  isConsistentSale,
  parseRatePercent,
  selectApplicableTaxes,
  type ConfiguredTax,
  type SaleTax,
  type TaxLineInput,
  type TaxPricingMode,
} from "@/lib/billing/tax/engine";

const HST: TaxLineInput = { studioTaxId: "hst", name: "HST", rateMilliPct: 13000, registrationNumber: "123456789RT0001" };
const GST: TaxLineInput = { studioTaxId: "gst", name: "GST", rateMilliPct: 5000, registrationNumber: "123456789RT0001" };
const PST: TaxLineInput = { studioTaxId: "pst", name: "PST", rateMilliPct: 7000, registrationNumber: null };
function sale(pricingMode: TaxPricingMode, referenceCents: number, lines: TaxLineInput[], discountCents = 0): SaleTax {
  const r = computeSaleTax({ pricingMode, referenceCents, discountCents, lines });
  if (!r.ok) throw new Error(r.error);
  return r.value;
}
describe("parseRatePercent with fewer than three decimals", () => {
  it.each([
    ["5.5", 5500],
    ["9.75", 9750],
    ["14.98", 14980],
    ["0.5", 500],
  ])("parses %j as %i thousandths of a percent", (raw, want) => {
    expect(parseRatePercent(raw)).toEqual({ ok: true, value: want });
  });
});
describe("selectApplicableTaxes for a tax assigned to several items", () => {
  const multi: ConfiguredTax = {
    studioTaxId: "hst-2027",
    name: "HST",
    rateMilliPct: 13000,
    registrationNumber: "123456789RT0001",
    effectiveFrom: "2027-01-01",
    effectiveTo: null,
    position: 1,
    appliesTo: [{ kind: "service", serviceId: "svc-1" }, { kind: "service", serviceId: "svc-2" }, { kind: "no_show_fee" }],
  };
  it.each([
    [{ kind: "service", serviceId: "svc-1" } as const],
    [{ kind: "service", serviceId: "svc-2" } as const],
    [{ kind: "no_show_fee" } as const],
  ])("applies to each assigned item: %j", (item) => {
    expect(selectApplicableTaxes([multi], item, "2027-02-01").map((l) => l.studioTaxId)).toEqual(["hst-2027"]);
  });
  it("still skips an item it is not assigned to", () => {
    expect(selectApplicableTaxes([multi], { kind: "late_cancellation_fee" }, "2027-02-01")).toEqual([]);
  });
});
describe("computeSaleTax, inclusive, split across two taxes", () => {
  it("gives the leftover cent to the line with the larger remainder: $1.00 with GST + PST is 5 + 6 cents", () => {
    const s = sale("inclusive", 100, [GST, PST]);
    expect(s).toMatchObject({ subtotalCents: 89, taxCents: 11, totalCents: 100 });
    expect(s.lines.map((l) => l.taxCents)).toEqual([5, 6]);
  });
  it("keeps the split with the lines in the other order", () => {
    expect(sale("inclusive", 100, [PST, GST]).lines.map((l) => l.taxCents)).toEqual([6, 5]);
  });
});
describe("computeRefundReversal guards", () => {
  const s113 = sale("exclusive", 10000, [HST]);
  it.each([
    [{ refundCents: -1, priorRefundedCents: 0, priorReversedLineTaxCents: [0] }],
    [{ refundCents: 100, priorRefundedCents: -1, priorReversedLineTaxCents: [0] }],
    [{ refundCents: 100, priorRefundedCents: 0, priorReversedLineTaxCents: [-1] }],
  ])("refuses a negative amount: %j", (args) => {
    expect(computeRefundReversal({ sale: s113, ...args })).toEqual({ ok: false, error: "amount_negative" });
  });
  it.each([
    [{ refundCents: 10.5, priorRefundedCents: 0, priorReversedLineTaxCents: [0] }],
    [{ refundCents: 100, priorRefundedCents: 0.5, priorReversedLineTaxCents: [0] }],
    [{ refundCents: 100, priorRefundedCents: 0, priorReversedLineTaxCents: [0.5] }],
  ])("refuses a fractional amount: %j", (args) => {
    expect(computeRefundReversal({ sale: s113, ...args })).toEqual({ ok: false, error: "amount_not_integer" });
  });
  it("never reverses negative tax when earlier refunds already reversed more than their share", () => {
    const r = computeRefundReversal({ sale: s113, refundCents: 100, priorRefundedCents: 100, priorReversedLineTaxCents: [500] });
    expect(r).toEqual({ ok: true, value: { subtotalCents: 100, taxCents: 0, lineTaxCents: [0] } });
  });
  it("refuses a reversal that would carry more tax than the refund itself", () => {
    const r = computeRefundReversal({ sale: s113, refundCents: 300, priorRefundedCents: 11000, priorReversedLineTaxCents: [0] });
    expect(r).toEqual({ ok: false, error: "inconsistent_sale" });
  });
  it("a fully discounted zero sale refunds nothing without dividing by zero", () => {
    const zero = sale("exclusive", 5000, [HST], 5000);
    expect(computeRefundReversal({ sale: zero, refundCents: 0, priorRefundedCents: 0, priorReversedLineTaxCents: [0] })).toEqual({
      ok: true,
      value: { subtotalCents: 0, taxCents: 0, lineTaxCents: [0] },
    });
  });
});
describe("isConsistentSale", () => {
  const s = sale("exclusive", 10000, [GST, PST]);
  it("accepts a computed sale", () => {
    expect(isConsistentSale(s)).toBe(true);
  });
  it("refuses lines that do not add up to the sale's tax", () => {
    expect(isConsistentSale({ ...s, lines: [{ ...s.lines[0], taxCents: 400 }, s.lines[1]] })).toBe(false);
  });
  it("refuses a negative line even when the lines still add up", () => {
    expect(isConsistentSale({ ...s, lines: [{ ...s.lines[0], taxCents: 1300 }, { ...s.lines[1], taxCents: -100 }] })).toBe(false);
  });
  it("refuses a fractional line even when the lines still add up", () => {
    expect(isConsistentSale({ ...s, lines: [{ ...s.lines[0], taxCents: 500.5 }, { ...s.lines[1], taxCents: 699.5 }] })).toBe(false);
  });
  it("refuses a negative subtotal balanced by a larger tax", () => {
    expect(isConsistentSale({ ...s, subtotalCents: -100, taxCents: 11300, lines: [{ ...s.lines[0], taxCents: 11300 }, { ...s.lines[1], taxCents: 0 }] })).toBe(false);
  });
});
