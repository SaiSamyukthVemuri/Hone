// QA Phase 4 (independent): money-math properties checked against independent reference arithmetic (BigInt, no shared helpers).
import { describe, expect, it } from "vitest";
import { allocateWithinSale, computeSaleTax } from "@/lib/billing/tax/engine";
import { proportionalFeeReturn } from "@/lib/billing/visit-payments-core";

function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { next, int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)) };
}
// Reference: round half up of n/d for non-negative integers, written without the engine's helper.
const ref = (n: bigint, d: bigint) => (2n * n + d) / (2n * d);
// Reference copy of the SQL formulas in 0446 (studio_sale_tax and studio_sale_tax_from_collected).
const sqlTax = (sub: number, rate: number) => Math.floor((sub * rate + 50000) / 100000);
function sqlFromCollected(collected: number, rate: number): number {
  let sub = Math.floor((collected * 100000) / (100000 + rate));
  while (sub + 1 + Math.floor(((sub + 1) * rate + 50000) / 100000) <= collected) sub++;
  while (sub > 0 && sub + Math.floor((sub * rate + 50000) / 100000) > collected) sub--;
  return sub;
}
const N = Number(process.env.QA_PROP_RUNS ?? 20000);

describe("QA phase 4: tax and fee arithmetic", () => {
  it("exclusive tax: the TS engine, the SQL formula and a reference half-up rounding agree on every amount and rate", () => {
    const r = rng(1);
    for (let i = 0; i < N; i++) {
      const sub = r.int(0, 200000);
      const rate = r.int(1, 30000);
      const ts = computeSaleTax({ pricingMode: "exclusive", referenceCents: sub, discountCents: 0, lines: [{ studioTaxId: "t", label: "T", rateMilliPct: rate } as never] });
      expect(ts.ok).toBe(true);
      if (!ts.ok) return;
      const want = Number(ref(BigInt(sub) * BigInt(rate), 100000n));
      expect([ts.value.taxCents, sqlTax(sub, rate)]).toEqual([want, want]);
    }
  });
  it("from-collected inverse: the subtotal SQL picks for a taxed total gives that exact total back, and is the largest that fits", () => {
    const r = rng(2);
    for (let i = 0; i < N; i++) {
      const rate = r.int(1, 30000);
      const sub = r.int(0, 150000);
      const total = sub + sqlTax(sub, rate);
      expect(sqlFromCollected(total, rate)).toBe(sub);
      const collected = r.int(0, 200000);
      const s = sqlFromCollected(collected, rate);
      expect(s + sqlTax(s, rate)).toBeLessThanOrEqual(collected);
      expect(s + 1 + sqlTax(s + 1, rate)).toBeGreaterThan(collected);
    }
  });
  it("inclusive tax: subtotal plus tax equals the price exactly, line taxes add up, nothing negative", () => {
    const r = rng(3);
    for (let i = 0; i < N; i++) {
      const price = r.int(0, 200000);
      const k = r.int(1, 3);
      const lines = Array.from({ length: k }, (_, j) => ({ studioTaxId: `t${j}`, label: `T${j}`, rateMilliPct: r.int(1, 15000) }));
      const s = computeSaleTax({ pricingMode: "inclusive", referenceCents: price, discountCents: r.int(0, price), lines: lines as never });
      expect(s.ok).toBe(true);
      if (!s.ok) return;
      expect(s.value.subtotalCents + s.value.taxCents).toBe(price - s.value.discountCents);
      expect(s.value.lines.reduce((n, l) => n + l.taxCents, 0)).toBe(s.value.taxCents);
      expect(s.value.lines.every((l) => l.taxCents >= 0)).toBe(true);
    }
  });
  it("refund tax reversal: any sequence of partial refunds that returns the whole sale reverses exactly the sale's tax, per line, never more than the refund", () => {
    const r = rng(4);
    for (let i = 0; i < N / 4; i++) {
      const k = r.int(1, 3);
      const lines = Array.from({ length: k }, (_, j) => ({ studioTaxId: `t${j}`, label: `T${j}`, rateMilliPct: r.int(1, 15000) }));
      const mode = r.next() < 0.5 ? "exclusive" : "inclusive";
      const sale = computeSaleTax({ pricingMode: mode, referenceCents: r.int(1, 100000), discountCents: 0, lines: lines as never });
      if (!sale.ok) throw new Error(sale.error);
      let prior = 0;
      let priorLines = lines.map(() => 0);
      while (prior < sale.value.totalCents) {
        const left = sale.value.totalCents - prior;
        const amount = r.next() < 0.3 ? left : r.int(1, left);
        const step = allocateWithinSale({ sale: sale.value, amountCents: amount, priorAmountCents: prior, priorLineTaxCents: priorLines });
        expect(step.ok, JSON.stringify({ sale: sale.value, amount, prior, priorLines })).toBe(true);
        if (!step.ok) return;
        expect(step.value.taxCents).toBeLessThanOrEqual(amount);
        expect(step.value.lineTaxCents.every((t) => t >= 0)).toBe(true);
        prior += amount;
        priorLines = priorLines.map((t, j) => t + step.value.lineTaxCents[j]);
        // Running total stays the reference proportion of tax (within one cent per line from rounding).
        const want = Number(ref(BigInt(prior) * BigInt(sale.value.taxCents), BigInt(sale.value.totalCents)));
        expect(Math.abs(priorLines.reduce((n, t) => n + t, 0) - want)).toBeLessThanOrEqual(0);
      }
      expect(priorLines).toEqual(sale.value.lines.map((l) => l.taxCents));
    }
  });
  it("platform fee return: partial refunds that return the whole charge return exactly the whole fee, each step within bounds", () => {
    const r = rng(5);
    for (let i = 0; i < N / 4; i++) {
      const charge = r.int(1, 200000);
      const fee = r.int(1, Math.max(1, Math.floor(charge / 10)));
      let refunded = 0;
      let returned = 0;
      while (refunded < charge) {
        const amount = r.next() < 0.3 ? charge - refunded : r.int(1, charge - refunded);
        const step = proportionalFeeReturn({ feeCents: fee, chargeCents: charge, refundCents: amount, alreadyRefundedCents: refunded, alreadyReturnedCents: returned }) ?? 0;
        expect(step).toBeGreaterThanOrEqual(0);
        refunded += amount;
        returned += step;
        expect(returned).toBeLessThanOrEqual(fee);
      }
      expect(returned).toBe(fee);
    }
  });
});
