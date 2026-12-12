import { computeRefundReversal, type SaleTax } from "@/lib/billing/tax/engine";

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

function saleOf(t: BillTax): SaleTax {
  const subtotal = t.saleTotalCents - t.saleTaxCents;
  return {
    pricingMode: "exclusive", referenceCents: subtotal, discountCents: 0, subtotalCents: subtotal, taxCents: t.saleTaxCents, totalCents: t.saleTotalCents,
    lines: t.saleTaxCents > 0 ? [{ studioTaxId: "sale", name: t.label ?? "", rateMilliPct: 0, registrationNumber: null, taxableCents: subtotal, taxCents: t.saleTaxCents }] : [],
  };
}

export function priceReductionBreakdown(t: BillTax, amountCents: number): PriceReductionBreakdown | null {
  const priorRefunded = t.saleTotalCents - t.liveTotalCents;
  const priorReversed = t.saleTaxCents - t.liveTaxCents;
  if (!Number.isInteger(amountCents) || amountCents < 1 || amountCents > t.liveTotalCents) return null;
  if (priorRefunded < 0 || priorReversed < 0 || t.liveTaxCents > t.liveTotalCents) return null;
  const share = computeRefundReversal({
    sale: saleOf(t),
    refundCents: amountCents,
    priorRefundedCents: priorRefunded,
    priorReversedLineTaxCents: t.saleTaxCents > 0 ? [priorReversed] : [],
  });
  if (!share.ok) return null;
  const afterTotal = t.liveTotalCents - amountCents;
  const afterTax = t.liveTaxCents - share.value.taxCents;
  return {
    pretaxCents: share.value.subtotalCents,
    taxCents: share.value.taxCents,
    totalCents: amountCents,
    after: { subtotalCents: afterTotal - afterTax, taxCents: afterTax, totalCents: afterTotal },
  };
}

export function formatPriceReduction(b: PriceReductionBreakdown, label: string | null, money: (cents: number) => string): string {
  const tax = label ?? "tax";
  return `Refund ${money(b.totalCents)}: ${money(b.pretaxCents)} + ${money(b.taxCents)} ${tax} reversed. `
    + `The bill becomes ${money(b.after.subtotalCents)} + ${money(b.after.taxCents)} ${tax} = ${money(b.after.totalCents)}.`;
}
