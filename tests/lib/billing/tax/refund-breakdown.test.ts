import { describe, expect, it } from "vitest";
import { formatPriceReduction, priceReductionBreakdown, type BillTax } from "@/lib/billing/tax/refund-breakdown";

const fresh: BillTax = { saleTotalCents: 8800, saleTaxCents: 800, liveTotalCents: 8800, liveTaxCents: 800, label: "HST" };
const money = (c: number) => `$${(c / 100).toFixed(2)}`;

describe("the breakdown shown before a price reduction is confirmed", () => {
  it("$11 off $88 at 10% is $10.00 before tax and $1.00 tax, leaving $70.00 + $7.00", () => {
    expect(priceReductionBreakdown(fresh, 1100)).toEqual({
      pretaxCents: 1000, taxCents: 100, totalCents: 1100, after: { subtotalCents: 7000, taxCents: 700, totalCents: 7700 },
    });
  });

  it("works from the running totals of earlier reductions, not from the amount alone", () => {
    const after333 = { saleTotalCents: 1130, saleTaxCents: 130, liveTotalCents: 797, liveTaxCents: 92, label: "HST" };
    expect(priceReductionBreakdown(after333, 333)?.taxCents).toBe(39);
    expect(priceReductionBreakdown({ ...after333, liveTotalCents: 131, liveTaxCents: 15 }, 131))
      .toMatchObject({ taxCents: 15, after: { totalCents: 0, taxCents: 0 } });
  });

  it("never reverses less than nothing after an out-of-order failure", () => {
    expect(priceReductionBreakdown({ saleTotalCents: 1050, saleTaxCents: 50, liveTotalCents: 1044, liveTaxCents: 49, label: "HST" }, 1))
      .toMatchObject({ taxCents: 0, pretaxCents: 1 });
  });

  it("clamps the tax catch-up to the amount reduced, as the database does, after repeated out-of-order failures", () => {
    // 1,130 sale with 130 tax; four rounds of a pending 5/5/9/5-cent card reduction, a 4-cent cash reduction, then the
    // card reduction failing leave 16 cents reduced and no tax reversed. visit_bill_reduction_tax takes 1 cent of tax
    // from the next 1-cent reduction, although the running share asks for 2.
    const deficit: BillTax = { saleTotalCents: 1130, saleTaxCents: 130, liveTotalCents: 1114, liveTaxCents: 130, label: "HST" };
    expect(priceReductionBreakdown(deficit, 1)).toEqual({
      pretaxCents: 0, taxCents: 1, totalCents: 1, after: { subtotalCents: 984, taxCents: 129, totalCents: 1113 },
    });
    expect(priceReductionBreakdown(deficit, 2)).toMatchObject({ taxCents: 2, pretaxCents: 0 });
  });

  it("previews every amount up to the bill on a consistent record", () => {
    const deficit: BillTax = { saleTotalCents: 1130, saleTaxCents: 130, liveTotalCents: 1114, liveTaxCents: 130, label: "HST" };
    for (const bill of [fresh, deficit]) {
      for (let amount = 1; amount <= bill.liveTotalCents; amount++) {
        const b = priceReductionBreakdown(bill, amount);
        expect(b, `${amount}`).not.toBeNull();
        expect(b!.taxCents).toBeLessThanOrEqual(amount);
        expect(b!.after.taxCents).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it("refuses more than the bill, a non-positive amount and an inconsistent record", () => {
    expect(priceReductionBreakdown(fresh, 8801)).toBeNull();
    expect(priceReductionBreakdown(fresh, 0)).toBeNull();
    expect(priceReductionBreakdown({ ...fresh, liveTaxCents: 900 }, 100)).toBeNull();
  });

  it("an exempt bill reduces with no tax", () => {
    expect(priceReductionBreakdown({ saleTotalCents: 8000, saleTaxCents: 0, liveTotalCents: 8000, liveTaxCents: 0, label: null }, 1000))
      .toEqual({ pretaxCents: 1000, taxCents: 0, totalCents: 1000, after: { subtotalCents: 7000, taxCents: 0, totalCents: 7000 } });
  });

  it("reads as money, naming the tax", () => {
    const b = priceReductionBreakdown(fresh, 1100)!;
    expect(formatPriceReduction(b, "HST", money)).toBe("Refund $11.00: $10.00 + $1.00 HST reversed. The bill becomes $70.00 + $7.00 HST = $77.00.");
    expect(formatPriceReduction(b, null, money)).toBe("Refund $11.00: $10.00 + $1.00 tax reversed. The bill becomes $70.00 + $7.00 tax = $77.00.");
  });
});
