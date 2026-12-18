import type { SettlementMethod } from "@/lib/billing/settlement-types";

export type SettlementCoverage =
  | { kind: "full" }
  | { kind: "part"; collectedCents: number; quotedCents: number; shortfallCents: number; beforeTax: boolean }
  | { kind: "unknown" }
  | { kind: "not_applicable" };

const COLLECTED: ReadonlySet<SettlementMethod> = new Set([
  "paid_cash",
  "paid_e_transfer",
  "paid_other_external",
]);

export function settlementCoverage(
  method: SettlementMethod,
  amountCents: number,
  quotedAmountCents: number | null | undefined,
  subtotalCents: number | null | undefined = null,
): SettlementCoverage {
  if (!COLLECTED.has(method)) return { kind: "not_applicable" };
  if (typeof quotedAmountCents !== "number") return { kind: "unknown" };
  const beforeTax = typeof subtotalCents === "number";
  const coveredCents = beforeTax ? subtotalCents : amountCents;
  if (coveredCents >= quotedAmountCents) return { kind: "full" };
  return {
    kind: "part",
    collectedCents: amountCents,
    quotedCents: quotedAmountCents,
    shortfallCents: quotedAmountCents - coveredCents,
    beforeTax,
  };
}
