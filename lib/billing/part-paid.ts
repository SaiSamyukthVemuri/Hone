import { formatCadFromCents } from "@/lib/billing/cad-amount";
import type { SettlementMethod } from "@/lib/billing/settlement-types";
import { settlementCoverage } from "@/lib/billing/settlement-coverage";
import type { RecordedTax } from "@/lib/billing/tax/recorded-sale-tax";

export const PART_PAID_LABEL = "Part paid";
export const PAYMENT_NOT_CONFIRMED_LABEL = "Payment not confirmed";
export const BALANCE_OWING_LABEL = "Remaining balance";
export const COLLECT_BALANCE_LABEL = "Collect balance";
export const NO_SECOND_PAYMENT_NOTE = "Hone cannot record another payment for this visit yet.";

export type PartPaid = {
  totalCents: number;
  paidCents: number;
  owedCents: number;
  waivedCents: number;
  returnedCents: number;
  unconfirmedCents: number;
  insurerCents?: number;
};

// Constraint: paid is only confirmed money; total = paid + waived + owed + the insurer's part.
export function partPaid(v: { totalCents: number; owedCents: number; waivedCents?: number; returnedCents?: number; unconfirmedCents?: number; insurerCents?: number }): PartPaid | null {
  const waivedCents = v.waivedCents ?? 0;
  const returnedCents = v.returnedCents ?? 0;
  const insurerCents = v.insurerCents ?? 0;
  const paidCents = v.totalCents - waivedCents - v.owedCents - insurerCents;
  if (v.owedCents <= 0 || paidCents <= returnedCents) return null;
  return { totalCents: v.totalCents, paidCents, owedCents: v.owedCents, waivedCents, returnedCents, unconfirmedCents: v.unconfirmedCents ?? 0, ...(insurerCents > 0 ? { insurerCents } : {}) };
}

export function balanceOwingText(cents: number, fmt: (cents: number) => string = formatCadFromCents): string {
  return `${BALANCE_OWING_LABEL} ${fmt(cents)}`;
}

export function unconfirmedText(cents: number, fmt: (cents: number) => string = formatCadFromCents): string {
  return `${PAYMENT_NOT_CONFIRMED_LABEL} ${fmt(cents)}`;
}

export function partPaidText(p: PartPaid, fmt: (cents: number) => string = formatCadFromCents): string {
  return [
    `Total ${fmt(p.totalCents)}`,
    `Paid ${fmt(p.paidCents)}`,
    ...(p.returnedCents > 0 ? [`Refunded ${fmt(p.returnedCents)}`] : []),
    ...(p.waivedCents > 0 ? [`Waived ${fmt(p.waivedCents)}`] : []),
    ...(p.insurerCents ? [`Insurance ${fmt(p.insurerCents)}`] : []),
    balanceOwingText(p.owedCents, fmt),
    ...(p.unconfirmedCents > 0 ? [unconfirmedText(p.unconfirmedCents, fmt)] : []),
  ].join(" · ");
}

export type SettledPayment = { kind: "settled" } | { kind: "nothing_paid"; totalCents: number } | { kind: "part"; partPaid: PartPaid } | { kind: "not_confirmed" };

// Constraint: another currency, or recorded tax that cannot be read, leaves the balance unknown, so none is shown.
export function settledPayment(s: {
  method: SettlementMethod;
  amountCents: number;
  quotedAmountCents: number | null;
  subtotalCents: number | null;
  feeTax: RecordedTax | null;
  otherCurrency: boolean;
}): SettledPayment {
  const cover = settlementCoverage(s.method, s.amountCents, s.quotedAmountCents, s.subtotalCents);
  if (cover.kind === "not_applicable") return { kind: "settled" };
  if (s.otherCurrency) return { kind: "not_confirmed" };
  if (cover.kind !== "part") return { kind: "settled" };
  if (cover.beforeTax && s.feeTax === null) return { kind: "not_confirmed" };
  const totalCents = s.feeTax ? s.feeTax.subtotalCents + s.feeTax.taxCents : cover.quotedCents;
  if (s.amountCents <= 0) return { kind: "nothing_paid", totalCents };
  const part = partPaid({ totalCents, owedCents: totalCents - s.amountCents });
  return part ? { kind: "part", partPaid: part } : { kind: "settled" };
}
