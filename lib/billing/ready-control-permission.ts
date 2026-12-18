import {
  unresolvedAmountMessage,
  type ResolvedSessionPaymentAmount,
  type SessionPaymentAmountResult,
} from "@/lib/billing/session-payment-amount";

export type SessionPaymentPresentation = {

  runChargeVisible: boolean;
  prepareFormAmount: ResolvedSessionPaymentAmount | null;
  bookedAmountCents: number | null;
  freeNoticeServiceName: string | null;
  unavailableExplanationVisible: boolean;
  unresolvedExplanation: string | null;
};

export function decideSessionPaymentPresentation(input: {
  attemptStatus: string | null;
  amountResult: SessionPaymentAmountResult | null;
  settlementQuotedAmountCents?: number | null;
  hasSettlement?: boolean;
  showPrepareForm: boolean;
}): SessionPaymentPresentation {
  const { attemptStatus, showPrepareForm } = input;
  const amountResult = input.amountResult ?? (input.settlementQuotedAmountCents === 0
    ? { kind: "free" as const, serviceName: "This visit", durationMinutes: null }
    : null);

  const isReady = attemptStatus === "ready";
  const runChargeVisible = isReady && amountResult?.kind === "resolved";
  const readyBlocked = isReady && !runChargeVisible;

  const settledOrInFlight = attemptStatus !== null && !isReady;
  const explain = showPrepareForm || readyBlocked;

  const isUnresolved =
    amountResult !== null &&
    amountResult.kind !== "resolved" &&
    amountResult.kind !== "free";

  const prepareFormAmount =
    showPrepareForm && amountResult?.kind === "resolved" ? amountResult : null;

  return {
    runChargeVisible,
    prepareFormAmount,
    bookedAmountCents: amountResult?.kind === "resolved" ? amountResult.amountCents : null,
    freeNoticeServiceName:
      amountResult?.kind === "free" && !settledOrInFlight && !input.hasSettlement
        ? amountResult.serviceName
        : null,
    unavailableExplanationVisible: explain && amountResult === null,
    unresolvedExplanation:
      explain && isUnresolved ? unresolvedAmountMessage(amountResult) : null,
  };
}
