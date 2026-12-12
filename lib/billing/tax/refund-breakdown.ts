import { divRoundHalfUp } from "@/lib/billing/tax/engine";

export type BillTax = {
  saleTotalCents: number;
  saleTaxCents: number;
  liveTotalCents: number;
  liveTaxCents: number;
  label: string | null;
};

export type PriceReductionBreakdown = {
  pretaxCents: number;
  taxCents: number;
  totalCents: number;
  after: { subtotalCents: number; taxCents: number; totalCents: number };
};

// Mirrors visit_bill_reduction_tax (0461): the running share of the sale's tax, kept between 0 and both the tax left
// and the amount reduced, so the preview accepts exactly the reductions the database accepts.
export function priceReductionBreakdown(t: BillTax, amountCents: number): PriceReductionBreakdown | null {
  const priorReversed = t.saleTaxCents - t.liveTaxCents;
  if (!Number.isInteger(amountCents) || amountCents < 1 || amountCents > t.liveTotalCents) return null;
  if (t.liveTotalCents > t.saleTotalCents || priorReversed < 0 || t.liveTaxCents > t.liveTotalCents) return null;
  const afterTotal = t.liveTotalCents - amountCents;
  const reduced = BigInt(t.saleTotalCents - afterTotal);
  const covered = t.saleTotalCents === 0 ? 0n : divRoundHalfUp(reduced * BigInt(t.saleTaxCents), BigInt(t.saleTotalCents));
  const step = covered - BigInt(priorReversed);
  const taxCents = Math.max(0, Math.min(Number(step), t.liveTaxCents, amountCents));
  const afterTax = t.liveTaxCents - taxCents;
  return {
    pretaxCents: amountCents - taxCents,
    taxCents,
    totalCents: amountCents,
    after: { subtotalCents: afterTotal - afterTax, taxCents: afterTax, totalCents: afterTotal },
  };
}

export function formatPriceReduction(b: PriceReductionBreakdown, label: string | null, money: (cents: number) => string): string {
  const tax = label ?? "tax";
  return `Refund ${money(b.totalCents)}: ${money(b.pretaxCents)} + ${money(b.taxCents)} ${tax} reversed. `
    + `The bill becomes ${money(b.after.subtotalCents)} + ${money(b.after.taxCents)} ${tax} = ${money(b.after.totalCents)}.`;
}
