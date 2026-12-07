import { describe, expect, it } from "vitest";
import {
  allocateWithinSale,
  computeRefundReversal,
  computeSaleTax,
  divRoundHalfUp,
  formatRatePercent,
  isConsistentSale,
  normalizeGstHstRegistration,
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
const QST: TaxLineInput = { studioTaxId: "qst", name: "QST", rateMilliPct: 9975, registrationNumber: "1234567890TQ0001" };

function sale(pricingMode: TaxPricingMode, referenceCents: number, lines: TaxLineInput[], discountCents = 0): SaleTax {
  const r = computeSaleTax({ pricingMode, referenceCents, discountCents, lines });
  if (!r.ok) throw new Error(r.error);
  return r.value;
}

function lineTaxes(s: SaleTax): number[] {
  return s.lines.map((l) => l.taxCents);
}

describe("divRoundHalfUp", () => {
  it.each([
    [5n, 10n, 1n],
    [4n, 10n, 0n],
    [15n, 10n, 2n],
    [25n, 10n, 3n],
    [0n, 7n, 0n],
  ])("%s / %s rounds half up to %s", (n, d, want) => {
    expect(divRoundHalfUp(n, d)).toBe(want);
  });

  it("refuses a negative numerator or a non-positive denominator", () => {
    expect(() => divRoundHalfUp(-1n, 2n)).toThrow(RangeError);
    expect(() => divRoundHalfUp(1n, 0n)).toThrow(RangeError);
  });
});

describe("computeSaleTax, exclusive", () => {
  it("adds 13% HST on top: $100.00 becomes $113.00", () => {
    const s = sale("exclusive", 10000, [HST]);
    expect(s).toMatchObject({ subtotalCents: 10000, taxCents: 1300, totalCents: 11300 });
    expect(s.lines).toEqual([{ ...HST, taxableCents: 10000, taxCents: 1300 }]);
  });

  it.each([
    [999, 130, 1129],
    [1, 0, 1],
    [4, 1, 5],
    [50, 7, 57],
    [3, 0, 3],
    [200000, 26000, 226000],
  ])("rounds %i cents half up to %i cents of HST (total %i)", (subtotal, tax, total) => {
    expect(sale("exclusive", subtotal, [HST])).toMatchObject({ subtotalCents: subtotal, taxCents: tax, totalCents: total });
  });

  it("rounds each line separately for GST + PST", () => {
    const s = sale("exclusive", 1010, [GST, PST]);
    expect(lineTaxes(s)).toEqual([51, 71]);
    expect(s.totalCents).toBe(1132);
  });

  it("applies the discount before tax", () => {
    const s = sale("exclusive", 10000, [HST], 1000);
    expect(s).toMatchObject({ referenceCents: 10000, discountCents: 1000, subtotalCents: 9000, taxCents: 1170, totalCents: 10170 });
  });

  it("a discount to zero is a zero sale with zero tax", () => {
    expect(sale("exclusive", 10000, [HST], 10000)).toMatchObject({ subtotalCents: 0, taxCents: 0, totalCents: 0 });
  });
});

describe("computeSaleTax, inclusive", () => {
  it("splits $113.00 into $100.00 + $13.00 HST", () => {
    expect(sale("inclusive", 11300, [HST])).toMatchObject({ subtotalCents: 10000, taxCents: 1300, totalCents: 11300 });
  });

  it.each([
    [999, 884, 115],
    [1, 1, 0],
    [113, 100, 13],
    [11299, 9999, 1300],
  ])("splits %i cents into %i + %i", (total, subtotal, tax) => {
    expect(sale("inclusive", total, [HST])).toMatchObject({ subtotalCents: subtotal, taxCents: tax, totalCents: total });
  });

  it("shares GST + QST in proportion to their rates and keeps the total exact", () => {
    const s = sale("inclusive", 11498, [GST, QST]);
    expect(s.subtotalCents).toBe(10000);
    expect(lineTaxes(s)).toEqual([500, 998]);
    expect(s.totalCents).toBe(11498);
  });

  it("a discount reduces the tax-included price", () => {
    expect(sale("inclusive", 11300, [HST], 1130)).toMatchObject({ subtotalCents: 9000, taxCents: 1170, totalCents: 10170 });
  });
});

describe("computeSaleTax, no tax", () => {
  it.each(["exclusive", "inclusive"] as const)("with no lines in %s mode the total is exactly today's amount", (mode) => {
    for (const cents of [0, 1, 999, 10000, 14500, 200000]) {
      const s = sale(mode, cents, [], 0);
      expect(s).toMatchObject({ subtotalCents: cents, taxCents: 0, totalCents: cents, lines: [] });
    }
  });
});

describe("computeSaleTax refusals", () => {
  it.each([
    [{ referenceCents: 10.5, discountCents: 0, lines: [HST] }, "amount_not_integer"],
    [{ referenceCents: -1, discountCents: 0, lines: [HST] }, "amount_negative"],
    [{ referenceCents: 100, discountCents: 101, lines: [HST] }, "discount_exceeds_price"],
    [{ referenceCents: 100, discountCents: 0, lines: [{ ...HST, rateMilliPct: 0 }] }, "rate_out_of_range"],
    [{ referenceCents: 100, discountCents: 0, lines: [{ ...HST, rateMilliPct: 30001 }] }, "rate_out_of_range"],
    [{ referenceCents: 100, discountCents: 0, lines: [{ ...HST, rateMilliPct: 1.5 }] }, "rate_out_of_range"],
    [{ referenceCents: 100, discountCents: 0, lines: [HST, HST] }, "duplicate_tax"],
  ])("refuses %j with %s", (input, error) => {
    expect(computeSaleTax({ pricingMode: "exclusive", ...input })).toEqual({ ok: false, error });
  });
});

describe("computeSaleTax invariants over a sweep", () => {
  const lineSets: TaxLineInput[][] = [[HST], [GST, PST], [GST, QST], [{ ...HST, rateMilliPct: 1 }], [{ ...HST, rateMilliPct: 30000 }]];
  it("subtotal + tax = total, lines sum to tax, and the result is deterministic", () => {
    for (const lines of lineSets) {
      for (const mode of ["exclusive", "inclusive"] as const) {
        for (let cents = 0; cents <= 3000; cents += 7) {
          const a = sale(mode, cents, lines);
          expect(isConsistentSale(a)).toBe(true);
          if (mode === "inclusive") expect(a.totalCents).toBe(cents);
          else expect(a.subtotalCents).toBe(cents);
          expect(sale(mode, cents, lines)).toEqual(a);
        }
      }
    }
  });

  it("exclusive tax per line is never more than half a cent from the exact product", () => {
    for (let cents = 0; cents <= 5000; cents += 3) {
      const s = sale("exclusive", cents, [GST, QST]);
      s.lines.forEach((l) => {
        const exact = (cents * l.rateMilliPct) / 100000;
        expect(Math.abs(l.taxCents - exact)).toBeLessThanOrEqual(0.5);
      });
    }
  });
});

describe("computeRefundReversal", () => {
  const s113 = sale("exclusive", 10000, [HST]);

  it("a full refund reverses all the tax", () => {
    const r = computeRefundReversal({ sale: s113, refundCents: 11300, priorRefundedCents: 0, priorReversedLineTaxCents: [0] });
    expect(r).toEqual({ ok: true, value: { subtotalCents: 10000, taxCents: 1300, lineTaxCents: [1300] } });
  });

  it("a partial refund reverses tax in proportion, and the completing refund takes the remainder", () => {
    const first = computeRefundReversal({ sale: s113, refundCents: 5000, priorRefundedCents: 0, priorReversedLineTaxCents: [0] });
    expect(first).toEqual({ ok: true, value: { subtotalCents: 4425, taxCents: 575, lineTaxCents: [575] } });
    const rest = computeRefundReversal({ sale: s113, refundCents: 6300, priorRefundedCents: 5000, priorReversedLineTaxCents: [575] });
    expect(rest).toEqual({ ok: true, value: { subtotalCents: 5575, taxCents: 725, lineTaxCents: [725] } });
  });

  it("many small refunds never reverse more tax than the sale carried", () => {
    const s = sale("exclusive", 999, [GST, QST]);
    let refunded = 0;
    let reversed = s.lines.map(() => 0);
    while (refunded < s.totalCents) {
      const step = Math.min(3, s.totalCents - refunded);
      const r = computeRefundReversal({ sale: s, refundCents: step, priorRefundedCents: refunded, priorReversedLineTaxCents: reversed });
      if (!r.ok) throw new Error(r.error);
      refunded += step;
      reversed = reversed.map((t, i) => t + r.value.lineTaxCents[i]);
      reversed.forEach((t, i) => expect(t).toBeLessThanOrEqual(s.lines[i].taxCents));
    }
    expect(reversed).toEqual(lineTaxes(s));
  });

  it("any sequence of refunds reverses exactly the sale's tax by completion, never more, never a negative subtotal", () => {
    for (const lines of [[HST], [GST, PST], [GST, QST]]) {
      for (const mode of ["exclusive", "inclusive"] as const) {
        for (const cents of [1, 7, 999, 1453]) {
          const s = sale(mode, cents, lines);
          for (const step of [1, 2, 3, 17, 499]) {
            let refunded = 0;
            let reversed = s.lines.map(() => 0);
            while (refunded < s.totalCents) {
              const amount = Math.min(step, s.totalCents - refunded);
              const r = computeRefundReversal({ sale: s, refundCents: amount, priorRefundedCents: refunded, priorReversedLineTaxCents: reversed });
              if (!r.ok) throw new Error(`${r.error} ${mode} ${cents} ${step}`);
              expect(r.value.subtotalCents).toBeGreaterThanOrEqual(0);
              refunded += amount;
              reversed = reversed.map((v, i) => v + r.value.lineTaxCents[i]);
            }
            expect(reversed).toEqual(lineTaxes(s));
          }
        }
      }
    }
  });

  it("refuses a refund above what remains", () => {
    expect(computeRefundReversal({ sale: s113, refundCents: 6301, priorRefundedCents: 5000, priorReversedLineTaxCents: [575] })).toEqual({
      ok: false,
      error: "refund_exceeds_remaining",
    });
  });

  it("refuses prior reversals larger than the line", () => {
    expect(computeRefundReversal({ sale: s113, refundCents: 1, priorRefundedCents: 0, priorReversedLineTaxCents: [1301] })).toEqual({
      ok: false,
      error: "inconsistent_sale",
    });
  });

  it("refuses an inconsistent snapshot", () => {
    const broken = { ...s113, totalCents: 11301 };
    expect(computeRefundReversal({ sale: broken, refundCents: 1, priorRefundedCents: 0, priorReversedLineTaxCents: [0] })).toEqual({
      ok: false,
      error: "inconsistent_sale",
    });
  });

  it("an untaxed sale reverses no tax", () => {
    const plain = sale("exclusive", 14500, []);
    expect(computeRefundReversal({ sale: plain, refundCents: 14500, priorRefundedCents: 0, priorReversedLineTaxCents: [] })).toEqual({
      ok: true,
      value: { subtotalCents: 14500, taxCents: 0, lineTaxCents: [] },
    });
  });
});

describe("allocateWithinSale, the snapshot is never re-priced", () => {
  it("an odd three-way split sums to the sale's tax exactly", () => {
    const s = sale("inclusive", 11300, [HST]);
    const parts = [3333, 3333, 4634];
    let prior = 0;
    let priorLines = [0];
    const shares: number[] = [];
    for (const amount of parts) {
      const r = allocateWithinSale({ sale: s, amountCents: amount, priorAmountCents: prior, priorLineTaxCents: priorLines });
      if (!r.ok) throw new Error(r.error);
      shares.push(r.value.taxCents);
      prior += amount;
      priorLines = [priorLines[0] + r.value.lineTaxCents[0]];
    }
    expect(shares).toEqual([383, 384, 533]);
  });

  it("backing tax out of a reduced exclusive bill uses the snapshot, not the exclusive formula", () => {
    const s = sale("exclusive", 10000, [HST]);
    const r = allocateWithinSale({ sale: s, amountCents: 6300, priorAmountCents: 0, priorLineTaxCents: [0] });
    expect(r).toEqual({ ok: true, value: { subtotalCents: 5575, taxCents: 725, lineTaxCents: [725] } });
    expect(sale("exclusive", 6300, [HST]).totalCents).toBe(7119);
  });

  it("recomputing from the same inputs reproduces the snapshot, so a retried prepare cannot change the tax", () => {
    const a = sale("exclusive", 14500, [GST, PST], 500);
    const b = sale("exclusive", 14500, [GST, PST], 500);
    expect(b).toEqual(a);
  });
});

describe("selectApplicableTaxes", () => {
  const svc = { kind: "service", serviceId: "svc-1" } as const;
  const base: ConfiguredTax = {
    studioTaxId: "hst-2027",
    name: "HST",
    rateMilliPct: 13000,
    registrationNumber: "123456789RT0001",
    effectiveFrom: "2027-01-01",
    effectiveTo: null,
    position: 1,
    appliesTo: [svc],
  };

  it("applies nothing before the effective date and the tax from that date on", () => {
    expect(selectApplicableTaxes([base], svc, "2026-12-31")).toEqual([]);
    expect(selectApplicableTaxes([base], svc, "2027-01-01")).toEqual([
      { studioTaxId: "hst-2027", name: "HST", rateMilliPct: 13000, registrationNumber: "123456789RT0001" },
    ]);
  });

  it("treats the effective-to date as the last taxed day", () => {
    const closed = { ...base, effectiveTo: "2027-06-30" };
    expect(selectApplicableTaxes([closed], svc, "2027-06-30")).toHaveLength(1);
    expect(selectApplicableTaxes([closed], svc, "2027-07-01")).toEqual([]);
  });

  it("picks the rate whose period covers the date after a rate change", () => {
    const old = { ...base, effectiveTo: "2027-06-30" };
    const next = { ...base, studioTaxId: "hst-2027b", rateMilliPct: 14000, effectiveFrom: "2027-07-01" };
    expect(selectApplicableTaxes([old, next], svc, "2027-06-30")[0].rateMilliPct).toBe(13000);
    expect(selectApplicableTaxes([old, next], svc, "2027-07-01")[0].rateMilliPct).toBe(14000);
  });

  it("applies only to assigned items", () => {
    expect(selectApplicableTaxes([base], { kind: "service", serviceId: "svc-2" }, "2027-02-01")).toEqual([]);
    expect(selectApplicableTaxes([base], { kind: "no_show_fee" }, "2027-02-01")).toEqual([]);
    const fees = { ...base, appliesTo: [{ kind: "no_show_fee" } as const] };
    expect(selectApplicableTaxes([fees], { kind: "no_show_fee" }, "2027-02-01")).toHaveLength(1);
    expect(selectApplicableTaxes([fees], { kind: "late_cancellation_fee" }, "2027-02-01")).toEqual([]);
  });

  it("orders lines by position", () => {
    const gst = { ...base, studioTaxId: "gst", name: "GST", rateMilliPct: 5000, position: 1 };
    const pst = { ...base, studioTaxId: "pst", name: "PST", rateMilliPct: 7000, position: 2 };
    expect(selectApplicableTaxes([pst, gst], svc, "2027-02-01").map((l) => l.name)).toEqual(["GST", "PST"]);
  });

  it("a malformed date applies nothing", () => {
    expect(selectApplicableTaxes([base], svc, "2027-1-1")).toEqual([]);
    expect(selectApplicableTaxes([base], svc, "")).toEqual([]);
  });

  it.each(["2027-02-29", "2027-13-01", "2027-01-32", "2027-04-31", "2027-00-10", "2027-03-00"])(
    "an impossible sale date %s applies nothing",
    (day) => {
      expect(selectApplicableTaxes([base], svc, day)).toEqual([]);
    },
  );

  it("a real leap day is taxed", () => {
    expect(selectApplicableTaxes([base], svc, "2028-02-29")).toHaveLength(1);
    const fromLeap = { ...base, effectiveFrom: "2028-02-29" };
    expect(selectApplicableTaxes([fromLeap], svc, "2028-02-29")).toHaveLength(1);
    expect(selectApplicableTaxes([fromLeap], svc, "2028-02-28")).toEqual([]);
  });

  it.each(["2027-02-29", "2027-13-01", "2027-01-32", "2027-04-31"])(
    "a tax whose effective-from %s is impossible applies nothing",
    (day) => {
      expect(selectApplicableTaxes([{ ...base, effectiveFrom: day }], svc, "2027-12-01")).toEqual([]);
    },
  );

  it.each(["2027-02-29", "2027-13-01", "2027-01-32", "2027-04-31"])(
    "a tax whose effective-to %s is impossible applies nothing",
    (day) => {
      expect(selectApplicableTaxes([{ ...base, effectiveTo: day }], svc, "2027-01-15")).toEqual([]);
    },
  );

  it("a studio with no configured taxes is untaxed", () => {
    expect(selectApplicableTaxes([], svc, "2027-02-01")).toEqual([]);
  });
});

describe("parseRatePercent and formatRatePercent", () => {
  it.each([
    ["13", 13000],
    ["13.0", 13000],
    ["9.975", 9975],
    ["5", 5000],
    [" 7 ", 7000],
    ["0.001", 1],
    ["30", 30000],
  ])("parses %j as %i", (raw, want) => {
    expect(parseRatePercent(raw)).toEqual({ ok: true, value: want });
  });

  it.each(["", "0", "0.000", "30.001", "9.9751", "-5", "13%", "1e1", "13,5", "abc", "100"])("refuses %j", (raw) => {
    expect(parseRatePercent(raw)).toEqual({ ok: false, error: "rate_out_of_range" });
  });

  it.each([
    [13000, "13"],
    [9975, "9.975"],
    [5500, "5.5"],
    [1, "0.001"],
  ])("formats %i as %s", (rate, text) => {
    expect(formatRatePercent(rate)).toBe(text);
  });
});

describe("normalizeGstHstRegistration", () => {
  it.each([
    ["123456789RT0001", "123456789RT0001"],
    ["123456789 RT 0001", "123456789RT0001"],
    ["123456789rt0001", "123456789RT0001"],
  ])("accepts %j", (raw, want) => {
    expect(normalizeGstHstRegistration(raw)).toBe(want);
  });

  it.each(["12345678RT0001", "123456789RP0001", "123456789RT001", "", "123456789"])("refuses %j", (raw) => {
    expect(normalizeGstHstRegistration(raw)).toBeNull();
  });
});
