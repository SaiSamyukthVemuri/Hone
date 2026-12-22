import { describe, expect, it } from "vitest";

import { businessShare, expenseCostCents, recoverableTaxCents, validateExpense } from "@/lib/practice-finance/expense";

const base = { incurredOn: "2026-11-10", vendor: " Dectro  Inc ", categoryKey: "probes", total: "113.00", tax: "13.00", taxRecoverable: true, businessUsePercent: "100", paymentMethod: "card", notes: "" };

describe("expense validation", () => {
  it("parses money exactly into cents and tidies the vendor", () => {
    const v = validateExpense({ ...base, total: "1,234.56", tax: "142.03" }, "cad", "2026-12-01");
    expect(v.ok).toBe(true);
    if (!v.ok) return;
    expect(v.draft.totalCents).toBe(123456);
    expect(v.draft.taxCents).toBe(14203);
    expect(v.draft.vendor).toBe("Dectro Inc");
    expect(v.draft.currency).toBe("CAD");
  });
  it("refuses tax at or above the total, future dates, bad percentages and unknown categories", () => {
    const v = validateExpense({ ...base, tax: "113.00", incurredOn: "2027-01-01", businessUsePercent: "0", categoryKey: "yachts" }, "CAD", "2026-12-01");
    expect(v.ok).toBe(false);
    if (v.ok) return;
    expect(Object.keys(v.errors).sort()).toEqual(["businessUsePercent", "categoryKey", "incurredOn", "tax"]);
  });
  it("refuses three-decimal amounts rather than rounding them silently", () => {
    expect(validateExpense({ ...base, total: "10.005" }, "CAD", "2026-12-01").ok).toBe(false);
  });
  it("a recoverable flag without tax is dropped", () => {
    const v = validateExpense({ ...base, tax: "" }, "CAD", "2026-12-01");
    expect(v.ok && v.draft.taxRecoverable).toBe(false);
  });
});

describe("expense cost rules", () => {
  it("recoverable tax is not a cost; non-recoverable tax is", () => {
    expect(expenseCostCents({ totalCents: 11300, taxCents: 1300, taxRecoverable: true, businessUsePercent: 100 })).toBe(10000);
    expect(expenseCostCents({ totalCents: 11300, taxCents: 1300, taxRecoverable: false, businessUsePercent: 100 })).toBe(11300);
  });
  it("business use takes its share once, rounding half away from zero", () => {
    expect(businessShare(10001, 50)).toBe(5001); // 5000.5 -> 5001
    expect(expenseCostCents({ totalCents: 11300, taxCents: 1300, taxRecoverable: true, businessUsePercent: 60 })).toBe(6000);
    expect(recoverableTaxCents({ taxCents: 1300, taxRecoverable: true, businessUsePercent: 60 })).toBe(780);
  });
  it("cost plus recoverable tax never exceeds what was paid", () => {
    for (let total = 101; total < 5000; total += 97) for (const pct of [1, 33, 50, 67, 100]) {
      const tax = Math.floor(total * 0.13);
      const e = { totalCents: total, taxCents: tax, taxRecoverable: true, businessUsePercent: pct };
      expect(expenseCostCents(e) + recoverableTaxCents(e)).toBeLessThanOrEqual(total + 1);
    }
  });
});
