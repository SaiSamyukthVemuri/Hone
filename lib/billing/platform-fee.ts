import { roundHalfUpPercentCents } from "@/lib/billing/manual-fee-percent";

// Constraint: the database holds the same cap (0597). 50 basis points = 0.50%.
export const PLATFORM_FEE_BPS = 50;

// Constraint: off unless exactly "on". Off: no new fee; only a press that lost the claim reads one.
export const platformFeeOn = (): boolean => process.env.HONE_PLATFORM_FEE === "on";

// Constraint: the same half-up rule is a CHECK on payment_charge_attempts.
export function computePlatformFeeCents(amountCents: number, feeBps: number): number {
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) return 0;
  if (!Number.isInteger(feeBps) || feeBps < 1 || feeBps > PLATFORM_FEE_BPS) return 0;
  return roundHalfUpPercentCents(amountCents, feeBps);
}

type FeeCandidate = { charge_reason: string | null; currency: string | null; amount_cents: number };

export const canCarryPlatformFee = (payment: FeeCandidate): boolean =>
  payment.charge_reason === "session_payment" && (payment.currency === "usd" || payment.currency === "cad");

// Constraint: a live US payment is refused without its fee. For Canada the claim itself decides (0597).
export const needsPlatformFee = (payment: FeeCandidate, livemode: boolean): boolean =>
  livemode && payment.charge_reason === "session_payment" && payment.currency === "usd";

type ReadError = { code?: string } | null;
// Constraint: only a missing migration 0597 means "no fee exists"; any other error is unknown.
export const platformFeeNotInstalled = (error: ReadError): boolean =>
  !!error && ["42703", "42P01", "PGRST202", "PGRST204", "PGRST205"].includes(error.code ?? "");

type ReadResult = { data: unknown; error: unknown };
// Constraint: for reports only. No charge, refund or webhook repeats a read for the fee.
export async function readWithPlatformFee<R extends ReadResult>(columns: string, feeColumns: string, read: (columns: string) => PromiseLike<R>): Promise<R> {
  const result = await read(`${columns}, ${feeColumns}`);
  return platformFeeNotInstalled(result.error as ReadError) ? read(columns) : result;
}

export const PLATFORM_FEE_READ_LIMIT_MS = 2000;

// Constraint: a fee read that does not answer in time counts as unreadable; it never holds up a payment.
export async function withinPlatformFeeReadLimit<T>(read: PromiseLike<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("platform_fee_read_timeout")), PLATFORM_FEE_READ_LIMIT_MS);
  });
  try {
    return await Promise.race([read, late]);
  } finally {
    clearTimeout(timer);
  }
}
