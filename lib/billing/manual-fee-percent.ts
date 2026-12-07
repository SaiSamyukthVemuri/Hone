import { MANUAL_FEE_AMOUNT_CEILING_CENTS } from "@/lib/billing/manual-fee-types";

export const PERCENT_BP_MIN = 1;
export const PERCENT_BP_MAX = 10000;
export const MAX_PERCENT_BASIS_CENTS = Math.floor((Number.MAX_SAFE_INTEGER - 5000) / PERCENT_BP_MAX);

export type PercentFeeRefusal = "invalid_percent" | "invalid_basis" | "at_or_above_ceiling";

export type PercentFeeResult =
  | { ok: true; amountCents: number; basisCents: number; percentBp: number }
  | { ok: false; reason: "no_fee_owed"; basisCents: number; percentBp: number }
  | { ok: false; reason: PercentFeeRefusal };

export function isValidPercentBp(bp: unknown): bp is number {
  return typeof bp === "number" && Number.isInteger(bp) && bp >= PERCENT_BP_MIN && bp <= PERCENT_BP_MAX;
}

export function roundHalfUpPercentCents(basisCents: number, percentBp: number): number {
  return Math.floor((basisCents * percentBp + 5000) / 10000);
}

export function computePercentFee(basisCents: unknown, percentBp: unknown): PercentFeeResult {
  if (!isValidPercentBp(percentBp)) return { ok: false, reason: "invalid_percent" };
  if (typeof basisCents !== "number" || !Number.isSafeInteger(basisCents) || basisCents < 0) {
    return { ok: false, reason: "invalid_basis" };
  }
  if (basisCents > MAX_PERCENT_BASIS_CENTS) return { ok: false, reason: "invalid_basis" };
  const amountCents = roundHalfUpPercentCents(basisCents, percentBp);
  if (amountCents <= 0) return { ok: false, reason: "no_fee_owed", basisCents, percentBp };
  if (amountCents >= MANUAL_FEE_AMOUNT_CEILING_CENTS) return { ok: false, reason: "at_or_above_ceiling" };
  return { ok: true, amountCents, basisCents, percentBp };
}

export function percentFeeRefusalMessage(reason: PercentFeeRefusal): string {
  switch (reason) {
    case "invalid_percent":
      return "The fee percentage is not set. Set it in Settings, Payments.";
    case "invalid_basis":
      return "This appointment's service price could not be used to calculate a percentage fee.";
    case "at_or_above_ceiling":
      return "The percentage fee for this appointment is above the maximum a single fee may be, so no fee was prepared. Nothing was capped or changed.";
  }
}

export function noFeeOwedMessage(basisCents: number, percentBp: number): string {
  return `Appointment price ${dollars(basisCents)} \u00d7 ${formatBasisPoints(percentBp)} = $0.00. No fee is owed, so there is nothing to prepare.`;
}

export function formatBasisPoints(bp: number): string {
  const whole = Math.floor(bp / 100);
  const frac = bp % 100;
  return frac === 0 ? `${whole}%` : `${whole}.${String(frac).padStart(2, "0").replace(/0$/, "")}%`;
}

export type FixedFeeCentsIssue = "not_configured" | "out_of_range" | null;

export function fixedFeeCentsIssue(cents: unknown): FixedFeeCentsIssue {
  if (cents == null || cents === 0) return "not_configured";
  if (typeof cents !== "number" || !Number.isInteger(cents) || cents < 0 || cents > MANUAL_FEE_AMOUNT_CEILING_CENTS) {
    return "out_of_range";
  }
  return null;
}

export type FeeConfigRow = {
  late_cancel_fee_cents?: unknown;
  no_show_fee_cents?: unknown;
  late_cancel_fee_mode?: unknown;
  no_show_fee_mode?: unknown;
  late_cancel_fee_percent_bp?: unknown;
  no_show_fee_percent_bp?: unknown;
} | null;

export function manualFeeConfigIssue(
  chargeReason: "late_cancellation_fee" | "no_show_fee",
  row: FeeConfigRow,
): "fixed_amount" | "percent_value" | "mode" | null {
  if (!row) return "mode";
  const late = chargeReason === "late_cancellation_fee";
  const mode = late ? row.late_cancel_fee_mode : row.no_show_fee_mode;
  if (mode === "percent") return isValidPercentBp(late ? row.late_cancel_fee_percent_bp : row.no_show_fee_percent_bp) ? null : "percent_value";
  if (mode === "fixed") return fixedFeeCentsIssue(late ? row.late_cancel_fee_cents : row.no_show_fee_cents) === null ? null : "fixed_amount";
  return "mode";
}

export function parsePercentTextToBp(raw: string): number | null {
  const s = raw.trim().replace(/%$/, "").trim();
  const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const bp = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0") || "0");
  return isValidPercentBp(bp) ? bp : null;
}

function dollars(cents: number): string {
  return "$" + String(Math.floor(cents / 100)) + "." + String(cents % 100).padStart(2, "0");
}

export function describeFeeAmount(a: {
  calcMode: "fixed" | "percent" | null | undefined;
  basisCents: number | null | undefined;
  percentBp: number | null | undefined;
  amountCents: number;
  currency: string;
}): string {
  const cur = a.currency.toUpperCase();
  if (a.calcMode === "percent" && typeof a.basisCents === "number" && typeof a.percentBp === "number") {
    return `${formatBasisPoints(a.percentBp)} of ${dollars(a.basisCents)} session price = ${dollars(a.amountCents)} ${cur}`;
  }
  return `${dollars(a.amountCents)} ${cur}`;
}
