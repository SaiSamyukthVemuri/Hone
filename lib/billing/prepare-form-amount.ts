export type PrepareFormReopen = {
  cancelledAttemptId: string;
  amount: string;
  reason: string;
};

export type PrepareFormEntry = {
  basis: string;
  amount?: string;
  reason?: string;
};

export type PrepareFormAmountSource = "typed" | "reopen" | "default";

export function resolvePrepareFormAmount(input: {
  entry: PrepareFormEntry | null;
  basis: string;
  reopen: PrepareFormReopen | null;
  latestAttemptId: string | null;
  defaultAmount: string;
  defaultReason: string;
}): { amount: string; reason: string; amountSource: PrepareFormAmountSource } {
  const entry = input.entry !== null && input.entry.basis === input.basis ? input.entry : null;
  const reopen =
    input.reopen !== null && input.reopen.cancelledAttemptId === input.latestAttemptId ? input.reopen : null;
  const typedAmount = entry?.amount;
  const amountSource: PrepareFormAmountSource =
    typedAmount !== undefined ? "typed" : reopen !== null ? "reopen" : "default";
  const amount = typedAmount ?? reopen?.amount ?? input.defaultAmount;
  const reason = entry?.reason ?? (reopen !== null ? reopen.reason : input.defaultReason);
  return { amount, reason, amountSource };
}
