import { describe, expect, it } from "vitest";
import {
  computeRefundReversal,
  computeServiceLineTax,
  parseRatePercent,
  selectApplicableTaxes,
  sumVisitLines,
  type ConfiguredTax,
  type SaleTax,
  type ServiceLineTax,
  type ServiceTaxChoice,
  type TaxLineInput,
  type TaxPricingMode,
  type TaxShare,
} from "@/lib/billing/tax/engine";

function tenPercent(): TaxLineInput {
  const rate = parseRatePercent("10");
  if (!rate.ok) throw new Error(rate.error);
  return { studioTaxId: "studio-tax-10", name: "Studio tax", rateMilliPct: rate.value, registrationNumber: null };
}

const named = (pricingMode: TaxPricingMode): ServiceTaxChoice => ({ kind: "named_tax", tax: tenPercent(), pricingMode });

function line(priceCents: number, choice: ServiceTaxChoice): ServiceLineTax {
  const r = computeServiceLineTax({ priceCents, choice });
  if (!r.ok) throw new Error(r.error);
  return r.value;
}

function cents(s: { subtotalCents: number; taxCents: number; totalCents: number }) {
  return { net: s.subtotalCents, tax: s.taxCents, gross: s.totalCents };
}

function refund(sale: SaleTax, refundCents: number, priorRefundedCents: number, priorTax: number): TaxShare {
  const r = computeRefundReversal({ sale, refundCents, priorRefundedCents, priorReversedLineTaxCents: sale.lines.length ? [priorTax] : [] });
  if (!r.ok) throw new Error(r.error);
  return r.value;
}

describe("HON-137 pilot: one service line, one choice", () => {
  it("added to price: $80.00 + $8.00 = $88.00", () => {
    const l = line(8000, named("exclusive"));
    expect(l.treatment).toBe("named_tax");
    expect(cents(l)).toEqual({ net: 8000, tax: 800, gross: 8800 });
    expect(l.lines).toEqual([{ ...tenPercent(), taxableCents: 8000, taxCents: 800 }]);
  });

  it("included in price: $80.00 is $72.73 net + $7.27 tax", () => {
    const l = line(8000, named("inclusive"));
    expect(cents(l)).toEqual({ net: 7273, tax: 727, gross: 8000 });
    expect(l.taxCents).toBe(l.totalCents - l.subtotalCents);
  });

  it("exempt consult: $20.00 / $0.00 / $20.00, marked exempt", () => {
    const l = line(2000, { kind: "exempt" });
    expect(l.treatment).toBe("exempt");
    expect(cents(l)).toEqual({ net: 2000, tax: 0, gross: 2000 });
    expect(l.lines).toEqual([]);
  });

  it("no tax configured keeps today's amount and stays distinct from exempt", () => {
    const none = line(2000, { kind: "no_tax_configured" });
    const exempt = line(2000, { kind: "exempt" });
    expect(cents(none)).toEqual(cents(exempt));
    expect(none.treatment).toBe("no_tax_configured");
    expect(none.treatment).not.toBe(exempt.treatment);
  });

  it.each([
    ["added", named("exclusive")],
    ["included", named("inclusive")],
    ["exempt", { kind: "exempt" } as const],
    ["no tax configured", { kind: "no_tax_configured" } as const],
  ])("complimentary zero-price line (%s) is zero net, tax and total", (_label, choice) => {
    const l = line(0, choice);
    expect(cents(l)).toEqual({ net: 0, tax: 0, gross: 0 });
    expect(l.lines.every((t) => t.taxCents === 0)).toBe(true);
  });

  it("refuses a fractional or negative price", () => {
    expect(computeServiceLineTax({ priceCents: 80.5, choice: named("exclusive") })).toEqual({ ok: false, error: "amount_not_integer" });
    expect(computeServiceLineTax({ priceCents: -1, choice: { kind: "exempt" } })).toEqual({ ok: false, error: "amount_negative" });
  });

  it("refuses a named tax with an out-of-range rate", () => {
    const choice: ServiceTaxChoice = { kind: "named_tax", tax: { ...tenPercent(), rateMilliPct: 0 }, pricingMode: "exclusive" };
    expect(computeServiceLineTax({ priceCents: 8000, choice })).toEqual({ ok: false, error: "rate_out_of_range" });
  });
});

describe("HON-137 worked example: combined visit and half refund", () => {
  const treatment = () => line(8000, named("exclusive"));
  const consult = () => line(2000, { kind: "exempt" });

  it("combined visit: $100.00 net, $8.00 tax, $108.00 total, each line rounded on its own", () => {
    expect(sumVisitLines([treatment(), consult()])).toEqual({ subtotalCents: 10000, taxCents: 800, totalCents: 10800 });
  });

  it("half refund of the $88.00 line reverses $40.00 net and $4.00 tax, leaving $60 / $4 / $64", () => {
    const r = refund(treatment(), 4400, 0, 0);
    expect(r).toEqual({ subtotalCents: 4000, taxCents: 400, lineTaxCents: [400] });
    const visit = sumVisitLines([treatment(), consult()]);
    expect({
      net: visit.subtotalCents - r.subtotalCents,
      tax: visit.taxCents - r.taxCents,
      gross: visit.totalCents - (r.subtotalCents + r.taxCents),
    }).toEqual({ net: 6000, tax: 400, gross: 6400 });
  });
});

describe("HON-137 rounding remainder across partial refunds, with the cap", () => {
  const included = () => line(8000, named("inclusive"));

  it("three partial refunds of the $80.00 included line reverse exactly $72.73 net and $7.27 tax", () => {
    const parts = [2667, 2667, 2666];
    let refunded = 0;
    let reversedTax = 0;
    let reversedNet = 0;
    const steps: TaxShare[] = [];
    for (const amount of parts) {
      const r = refund(included(), amount, refunded, reversedTax);
      steps.push(r);
      refunded += amount;
      reversedTax += r.taxCents;
      reversedNet += r.subtotalCents;
    }
    expect(steps.map((s) => [s.subtotalCents, s.taxCents])).toEqual([
      [2425, 242],
      [2424, 243],
      [2424, 242],
    ]);
    const priorNet = steps[0].subtotalCents + steps[1].subtotalCents;
    const priorTax = steps[0].taxCents + steps[1].taxCents;
    expect(steps[2]).toMatchObject({ subtotalCents: included().subtotalCents - priorNet, taxCents: included().taxCents - priorTax });
    expect({ reversedNet, reversedTax }).toEqual({ reversedNet: 7273, reversedTax: 727 });
  });

  it("refuses a refund past the original cents, after completion and mid-sequence", () => {
    expect(computeRefundReversal({ sale: included(), refundCents: 1, priorRefundedCents: 8000, priorReversedLineTaxCents: [727] })).toEqual({
      ok: false,
      error: "refund_exceeds_remaining",
    });
    expect(computeRefundReversal({ sale: included(), refundCents: 2667, priorRefundedCents: 5334, priorReversedLineTaxCents: [485] })).toEqual({
      ok: false,
      error: "refund_exceeds_remaining",
    });
  });

  it("at every step reversed net and tax stay within the original line, and the final refund takes what remains", () => {
    for (const mode of ["exclusive", "inclusive"] as const) {
      for (const price of [1, 7, 113, 999, 1453]) {
        const l = line(price, named(mode));
        for (const step of [1, 3, 17, 2667]) {
          let refunded = 0;
          let reversedTax = 0;
          let reversedNet = 0;
          while (refunded < l.totalCents) {
            const amount = Math.min(step, l.totalCents - refunded);
            const isFinal = refunded + amount === l.totalCents;
            const r = refund(l, amount, refunded, reversedTax);
            if (isFinal) {
              expect(r.taxCents).toBe(l.taxCents - reversedTax);
              expect(r.subtotalCents).toBe(l.subtotalCents - reversedNet);
            }
            refunded += amount;
            reversedTax += r.taxCents;
            reversedNet += r.subtotalCents;
            expect(r.subtotalCents).toBeGreaterThanOrEqual(0);
            expect(reversedTax).toBeLessThanOrEqual(l.taxCents);
            expect(reversedNet).toBeLessThanOrEqual(l.subtotalCents);
          }
          expect({ reversedNet, reversedTax }).toEqual({ reversedNet: l.subtotalCents, reversedTax: l.taxCents });
        }
      }
    }
  });
});

describe("Sam, 7 Dec: a tax that starts in the future applies from the visit date on", () => {
  const service = { kind: "service", serviceId: "svc-treatment" } as const;
  const startsJan1: ConfiguredTax = {
    ...tenPercent(),
    effectiveFrom: "2027-01-01",
    effectiveTo: null,
    position: 1,
    appliesTo: [service],
  };
  function visitLine(visitDate: string) {
    const [tax] = selectApplicableTaxes([startsJan1], service, visitDate);
    return line(8000, tax ? { kind: "named_tax", tax, pricingMode: "exclusive" } : { kind: "no_tax_configured" });
  }

  it("a visit the day before the start date is charged no tax", () => {
    expect(cents(visitLine("2026-12-31"))).toEqual({ net: 8000, tax: 0, gross: 8000 });
  });

  it.each(["2027-01-01", "2027-01-02", "2027-06-30"])("a visit on %s, on or after the start date, is taxed", (day) => {
    expect(cents(visitLine(day))).toEqual({ net: 8000, tax: 800, gross: 8800 });
  });
});
