"use client";

import { emitCheckoutComplete } from "@/lib/sounds/checkout";
import type { HistoryLine } from "@/lib/billing/visit-payments-core";
import { VisitMoneyBlock } from "@/components/visit-money-block";
import type { VisitMoneySummary } from "@/lib/billing/visit-money";
import type { PaymentCurrency } from "@/lib/billing/payment-jurisdiction";
import { refundDisplayState } from "@/lib/billing/refund-display-state";
import { createContext, useContext, useEffect, useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { checkoutDraftAmount, useCheckoutFeeDraft, waivedVisitData, type CheckoutFeeDraft } from "@/components/checkout-fee-fields";
import { waiveAppointmentFeeAction } from "@/app/(app)/appointment-settlement-actions";
import type { CheckoutMethod } from "@/components/checkout-method-picker";
import type {
  ChargeReceiptNews,
  SessionPaymentEligibility,
  SessionPaymentExistingAttemptSummary,
} from "@/lib/billing/session-payment-types";
import type {
  ResolvedSessionPaymentAmount,
  SessionPaymentAmountResult,
} from "@/lib/billing/session-payment-amount";
import { decideSessionPaymentPresentation } from "@/lib/billing/ready-control-permission";
import { resolvePrepareFormAmount, type PrepareFormEntry, type PrepareFormReopen } from "@/lib/billing/prepare-form-amount";
import {
  NO_CARD_ON_FILE_REASON,
  SESSION_PAYMENT_ADJUSTMENT_REASON_MAX_LENGTH,
  SESSION_PAYMENT_AMOUNT_CEILING_CENTS,
  SESSION_PAYMENT_INTERNAL_NOTE_MAX_LENGTH,
} from "@/lib/billing/session-payment-types";
import {
  centsToAmountInputValue,
  formatCadFromCents as formatCents,
  parseCadAmountToCents,
} from "@/lib/billing/cad-amount";
import { currencyLabel, currencyName, formatMoney } from "@/lib/billing/payment-jurisdiction";
import { OWNER_ONLY_AMOUNT_ERROR } from "@/lib/billing/checkout-final-amount";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { PendingLink } from "@/components/pending-link";
import { receiptViewHref } from "@/lib/billing/receipt-view-href";
import { isServerActionTransportFailure } from "@/lib/reliability/server-action-transport";
import {
  derivePaymentSummary,
  REFUND_REVIEW_HEADING,
  REFUND_ACTION_HEADING,
  humanChargeFailure,
  maskReceiptEmail,
  technicalRowsForAttempt,
} from "@/lib/payments/payment-summary-presenter";
import { PaymentSummaryCard } from "@/components/payment/payment-summary-card";
import { ReceiptStatus } from "@/components/payment/receipt-status";
import { TechnicalPaymentDetails } from "@/components/payment/technical-payment-details";
import { AppointmentSettlementControls } from "@/components/appointment-settlement-controls";
import { CheckoutTaxRows } from "@/components/checkout-tax-rows";
import { GuardedButton } from "@/components/guarded-button";
import { usePressGuard } from "@/components/use-press-guard";
import { savedCardLabel } from "@/lib/payment-methods/card-label";
import { saleTaxBreakdown, type AppointmentSaleTax } from "@/lib/billing/tax/sale-tax-rate";
import type { SettlementMethod } from "@/lib/billing/settlement-types";
import { plainCardBlock } from "@/lib/billing/session-payment-blocked-copy";

type PrepareResult =
  | { ok: true; attemptId: string }
  | {
      ok: false;
      error: string;
      blockingReasons?: string[];
      noChargeRequired?: boolean;
    };

type ExecuteResult =
  | {
      ok: true;
      outcome: "succeeded";
      stripePaymentIntentId: string;
      stripeChargeId: string | null;
      receipt?: PromiseLike<ChargeReceiptNews>;
    }
  | {
      ok: false;
      outcome: string;
      error: string;
      blockingReasons?: string[];
      failureCode?: string | null;
    };

type SendReceiptResult =
  | { ok: true; outcome: "sent"; emailTo: string }
  | {
      ok: false;
      outcome: string;
      error: string;
      emailTo?: string;
      sentAt?: string | null;
    };

type LiveReceipt = ChargeReceiptNews | { state: "sending" };

const RECEIPT_NEWS_WAIT_MS = 10_000;
const RECEIPT_NEWS_STATES = ["not_attempted", "sent", "not_sent", "unknown"];

// Constraint: a silent connection, a drop or an older server's answer all count as unconfirmed.
async function settledReceiptNews(receipt: PromiseLike<ChargeReceiptNews>): Promise<ChargeReceiptNews> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const waited = new Promise<ChargeReceiptNews>((resolve) => {
    timer = setTimeout(() => resolve({ state: "unknown" }), RECEIPT_NEWS_WAIT_MS);
  });
  try {
    const news = await Promise.race([receipt, waited]);
    return RECEIPT_NEWS_STATES.includes(news?.state) ? news : { state: "unknown" };
  } catch {
    return { state: "unknown" };
  } finally {
    clearTimeout(timer);
  }
}

type PrepareAction = (formData: FormData) => Promise<PrepareResult>;
type ExecuteAction = (formData: FormData) => Promise<ExecuteResult>;
type SendReceiptAction = (formData: FormData) => Promise<SendReceiptResult>;

type RefundResult =
  | {
      ok: true;
      outcome: "succeeded";
      stripeRefundId: string;
      refundedAt: string;
      refundAmountCents: number;
    }
  | {
      ok: false;
      outcome: string;
      error: string;
      failureCode?: string | null;
    };

type RefundAction = (formData: FormData) => Promise<RefundResult>;

type CancelReadyResult =
  | { ok: true; previousAmountCents: number }
  | { ok: false; error: string };

type CancelReadyAction = (formData: FormData) => Promise<CancelReadyResult>;

function formatCadFromCents(cents: number | null): string {
  if (cents == null) return "";
  return formatCents(cents);
}

const STATUS_LABEL: Record<string, string> = {
  ready: "Ready",
  pending_stripe: "Pending Stripe",
  succeeded: "Succeeded",
  failed: "Failed",
  cancelled: "Cancelled",
  blocked: "Blocked",
  expired: "Expired",
};

const ACTIVE_STATUSES = new Set([
  "ready",
  "pending_stripe",
  "succeeded",
]);
const TERMINAL_RETRY_STATUSES = new Set([
  "failed",
  "cancelled",
  "blocked",
  "expired",
]);

export function SessionPaymentPrepareCard({
  sessionId,
  clientId,
  eligibility,
  amountResult = null,
  isOwner = false,
  appointmentId = null,
  settledMethod = null,
  settledId = null,
  settledAmountCents = null,
  settledQuotedCents = null,
  settledSubtotalCents = null,
  settlementQuotedAmountCents = null,
  saleTax = null,
  canRecordSettlement = true,
  canFinishAndWaive = false,
  visitBilled = false,
  billedMoney = null,
  billedStillToCollectCents = null,
  billedEntries,
  billedCurrency = null,
  onSettlementRecorded,
  initialMethod,
  initialFeeDraft,
  onDraftObserved,
  onWaiverSelected,
  prepareAction,
  executeAction,
  sendReceiptAction,
  refundAction,
  cancelReadyAction,
  receiptHrefFor,
}: {
  receiptHrefFor?: ReceiptHrefFor;
  sessionId: string;
  clientId: string;
  eligibility: SessionPaymentEligibility;
  isOwner?: boolean;
  appointmentId?: string | null;
  settledMethod?: SettlementMethod | null;
  settledId?: string | null;
  settledAmountCents?: number | null;
  settledQuotedCents?: number | null;
  settledSubtotalCents?: number | null;
  settlementQuotedAmountCents?: number | null;
  saleTax?: AppointmentSaleTax | null;
  canRecordSettlement?: boolean;
  canFinishAndWaive?: boolean;
  visitBilled?: boolean;
  billedMoney?: VisitMoneySummary | null;
  billedStillToCollectCents?: number | null;
  billedEntries?: ReadonlyArray<HistoryLine>;
  billedCurrency?: PaymentCurrency | null;
  onSettlementRecorded?: () => void | Promise<void>;
  initialMethod?: CheckoutMethod;
  initialFeeDraft?: CheckoutFeeDraft;
  onDraftObserved?: (draft: CheckoutFeeDraft | undefined) => void;
  onWaiverSelected?: (selected: boolean) => void;
  amountResult?: SessionPaymentAmountResult | null;
  prepareAction: PrepareAction;
  executeAction: ExecuteAction;
  sendReceiptAction: SendReceiptAction;
  refundAction: RefundAction;
  cancelReadyAction?: CancelReadyAction;
}) {
  const router = useRouter();
  const [prepareError, setPrepareError] = useState<string | null>(null);
  const [prepareNoCharge, setPrepareNoCharge] = useState<string | null>(null);
  const [prepareBlockingReasons, setPrepareBlockingReasons] = useState<string[]>(
    [],
  );
  const [preparePending, startPrepareTransition] = useTransition();
  const [preparedAttempt, setPrepareJustSucceeded] = useState<
    { attemptId: string } | null
  >(null);
  const [chargeFocusAttemptId, setChargeFocusAttemptId] = useState<string | null>(null);
  const [reopen, setReopen] = useState<PrepareFormReopen | null>(null);
  const [entry, setEntry] = useState<PrepareFormEntry | null>(null);

  const [liveReceipt, setLiveReceipt] = useState<{ attemptId: string; news: LiveReceipt } | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    setLiveReceipt((live) => (live?.news.state === "unknown" ? null : live));
  }, [eligibility]);
  async function followReceipt(attemptId: string, receipt: PromiseLike<ChargeReceiptNews>) {
    setLiveReceipt({ attemptId, news: { state: "sending" } });
    const news = await settledReceiptNews(receipt);
    if (!mounted.current) return;
    setLiveReceipt({ attemptId, news });
    if (news.state === "sent" || news.state === "not_attempted") return;
    router.refresh();
    try { await onSettlementRecorded?.(); } catch { }
  }

  const prepareJustSucceeded =
    preparedAttempt !== null && !eligibility.existingAttempts.some((a) => a.id === preparedAttempt.attemptId)
      ? preparedAttempt : null;
  const activeAttempt =
    eligibility.existingAttempts.find((a) =>
      ACTIVE_STATUSES.has(a.status),
    ) ?? null;
  const latestHistoricalAttempt =
    eligibility.existingAttempts[0] ?? null;
  const activeRefund =
    activeAttempt !== null
      ? refundDisplayState({
          chargeStatus: activeAttempt.status,
          amountCents: activeAttempt.amountCents,
          refundStatus: activeAttempt.refundStatus,
          refundAmountCents: activeAttempt.refundAmountCents,
          providerRefundStatus: activeAttempt.stripeRefundStatus,
          stripeRefundId: activeAttempt.stripeRefundId,
          cumulativeFullRefundVerified: activeAttempt.cumulativeFullRefundVerified,
        })
      : null;
  const fullyRefunded =
    activeAttempt !== null &&
    activeAttempt.status === "succeeded" &&
    activeRefund?.kind === "refunded" &&
    activeRefund.remainingRefundableCents === 0;
  const cardMoneyHeld = activeAttempt !== null && !fullyRefunded;

  const previousTerminalAttempt =
    !activeAttempt &&
    latestHistoricalAttempt &&
    TERMINAL_RETRY_STATUSES.has(latestHistoricalAttempt.status)
      ? latestHistoricalAttempt
      : null;

  const mayCollectPayment = settledMethod === null || settledMethod === "still_owes";
  const showPrepareForm =
    eligibility.eligible && !activeAttempt && !prepareJustSucceeded && mayCollectPayment;
  const eligibleDetails = eligibility.eligible ? eligibility : null;

  const presentation = decideSessionPaymentPresentation({
    attemptStatus: activeAttempt?.status ?? null,
    amountResult: amountResult ?? null,
    settlementQuotedAmountCents,
    hasSettlement: settledMethod !== null,
    showPrepareForm,
  });

  const bookedCents = presentation.bookedAmountCents;
  const freeVisit = presentation.freeNoticeServiceName !== null;
  const canOfferSettlement = Boolean(appointmentId && canRecordSettlement && !cardMoneyHeld && !prepareJustSucceeded && (!freeVisit || settledMethod));
  const offerFinishWaiver = Boolean(appointmentId && isOwner && canFinishAndWaive && !canRecordSettlement
    && !visitBilled && !settledMethod && !cardMoneyHeld && !prepareJustSucceeded && (settlementQuotedAmountCents ?? 0) > 0);
  const draftReference = presentation.prepareFormAmount?.amountCents ?? settlementQuotedAmountCents;
  const [feeDraft, setFeeDraft] = useCheckoutFeeDraft(
    canOfferSettlement && isOwner && !settledMethod ? draftReference : null, initialFeeDraft,
  );
  const outstandingBeforeTax = saleTax?.kind === "taxed" ? settledSubtotalCents ?? settledAmountCents : settledAmountCents;
  const outstanding = settledMethod === "still_owes" && outstandingBeforeTax !== null && outstandingBeforeTax > 0
    ? outstandingBeforeTax : null;
  useEffect(() => { onDraftObserved?.(feeDraft); });
  const formAmount = presentation.prepareFormAmount;
  const entryBasis = `${formAmount?.amountCents ?? ""}:${outstanding ?? ""}:${feeDraft ? "draft" : "local"}`;
  const prepareValues = resolvePrepareFormAmount({
    entry,
    basis: entryBasis,
    reopen,
    latestAttemptId: latestHistoricalAttempt?.id ?? null,
    defaultAmount: feeDraft?.finalFee ?? centsToAmountInputValue(outstanding ?? formAmount?.amountCents ?? 0),
    defaultReason: feeDraft?.reason
      ?? (outstanding !== null && formAmount !== null && outstanding !== formAmount.amountCents ? "Collect recorded outstanding balance" : ""),
  });
  function recordEntry(next: { amount?: string; reason?: string }) {
    setEntry((prev) => ({ ...(prev !== null && prev.basis === entryBasis ? prev : { basis: entryBasis }), ...next }));
  }
  function changeFee(next: CheckoutFeeDraft) {
    recordEntry({
      ...(next.finalFee !== feeDraft?.finalFee ? { amount: next.finalFee } : {}),
      ...(next.reason !== feeDraft?.reason ? { reason: next.reason } : {}),
    });
    setFeeDraft(next);
  }
  function changeAmount(value: string) {
    recordEntry({ amount: value });
    if (feeDraft) setFeeDraft({ ...feeDraft, finalFee: value });
  }
  function changeReason(value: string) {
    recordEntry({ reason: value });
    if (feeDraft) setFeeDraft({ ...feeDraft, reason: value });
  }
  function reopenAmount(attemptId: string, previousCents: number) {
    setPrepareJustSucceeded(null);
    setReopen({ cancelledAttemptId: attemptId, amount: centsToAmountInputValue(previousCents), reason: "" });
    setEntry(null);
    setFeeDraft(undefined);
    router.refresh();
  }
  const confirmWaiver = Boolean(feeDraft && checkoutDraftAmount(prepareValues.amount) === 0);
  const needsSavedCard = !eligibility.eligible && eligibility.blockingReasons.includes(NO_CARD_ON_FILE_REASON);
  const stripeForm = presentation.prepareFormAmount !== null && eligibleDetails ? (
    <PrepareForm
      focusAmountOnMount={reopen !== null && latestHistoricalAttempt?.id === reopen.cancelledAttemptId}
      finalAmount={prepareValues.amount}
      reason={prepareValues.reason}
      onAmountChange={changeAmount}
      onReasonChange={changeReason}
      confirmWaiver={confirmWaiver}
      saleTax={saleTax}
      sessionId={sessionId}
      eligibility={eligibleDetails}
      amount={presentation.prepareFormAmount}
      isOwner={isOwner}
      pending={preparePending}
      error={prepareError}
      noChargeRequired={prepareNoCharge}
      blockingReasons={prepareBlockingReasons}
      onSubmit={(fd) => {
        setPrepareError(null);
        setPrepareNoCharge(null);
        setPrepareBlockingReasons([]);
        startPrepareTransition(async () => {
          if (confirmWaiver && appointmentId && feeDraft) {
            if (!feeDraft.reason.trim()) {
              setPrepareError("Enter a reason for the fee waiver.");
              return;
            }
            const result = await waiveAppointmentFeeAction(waivedVisitData(appointmentId, feeDraft, fd.get("internal_note")));
            if (!result.ok) {
              setPrepareError(result.message);
              return;
            }
            setPrepareNoCharge("Fee waiver recorded.");
            router.refresh();
            if (onSettlementRecorded) {
              try { await onSettlementRecorded(); } catch { }
            }
            return;
          }
          const r = await prepareAction(fd);
          if (r.ok) {
            recordEntry({ amount: prepareValues.amount, reason: prepareValues.reason });
            setPrepareJustSucceeded({ attemptId: r.attemptId });
            router.refresh();
            return;
          }
          if (r.noChargeRequired) {
            setPrepareNoCharge(r.error);
            return;
          }
          setPrepareError(r.error);
          setPrepareBlockingReasons(r.blockingReasons ?? []);
        });
      }}
    />
  ) : null;
  const stripeUnavailable = freeVisit || stripeForm
    ? undefined
    : needsSavedCard
      ? "Card payment needs an authorized saved card."
      : "Card payment is unavailable for this visit.";

  return (
    <ReceiptHrefContext.Provider value={receiptHrefFor ?? null}>
    <VisitBilledContext.Provider value={visitBilled}>
    <section
      className="flex flex-col gap-3 rounded-lg border border-neutral-200 p-5 dark:border-neutral-800"
      aria-label="Session payment"
    >
      <header>
        <h2 className="text-sm font-medium uppercase tracking-wider text-neutral-500">
          Session payment
        </h2>
        <p className="mt-1 text-xs text-neutral-500">
          This prepares a payment record. The client is not charged until you
          run the charge.
        </p>
      </header>

      {visitBilled && billedMoney && <VisitMoneyBlock summary={billedMoney} currency={billedCurrency} stillToCollectCents={billedStillToCollectCents} entries={billedEntries} />}
      {!(visitBilled && billedMoney && activeAttempt?.status === "succeeded") && (<>
      {activeAttempt && (
        <AttemptStatusPanel
          attempt={activeAttempt}
          runChargeVisible={presentation.runChargeVisible && mayCollectPayment}
          bookedCents={bookedCents}
          cancelReadyAction={cancelReadyAction}
          onAmountReopened={reopenAmount}
          onChargeFailed={setChargeFocusAttemptId}
          onReceiptStarted={followReceipt}
          liveReceipt={liveReceipt?.attemptId === activeAttempt.id ? liveReceipt.news : null}
          focusOnMount={chargeFocusAttemptId === activeAttempt.id}
          reopenPending={reopen !== null && reopen.cancelledAttemptId === activeAttempt.id}
          sessionId={sessionId}
          clientId={clientId}
          isOwner={isOwner}
          executeAction={executeAction}
          sendReceiptAction={sendReceiptAction}
          refundAction={refundAction}
        />
      )}
      </>)}

      {previousTerminalAttempt && (
        <PreviousTerminalCallout
          attempt={previousTerminalAttempt}
          nextStep={terminalNextStep({ charge: mayCollectPayment && stripeForm !== null && !offerFinishWaiver, record: mayCollectPayment && canOfferSettlement })}
          isOwner={isOwner}
          focusOnMount={chargeFocusAttemptId === previousTerminalAttempt.id}
        />
      )}

      {prepareJustSucceeded && !activeAttempt && (
        <div className="rounded-md border border-green-300 bg-green-50 p-3 text-xs text-green-900 dark:border-green-800 dark:bg-green-950/30 dark:text-green-200">
          <p className="font-medium">Session payment prepared.</p>
          <p className="mt-1">
            You can now run the charge.
          </p>
        </div>
      )}

      {appointmentId && (canOfferSettlement || offerFinishWaiver) && (
        <AppointmentSettlementControls
          feeDraft={feeDraft}
          onFeeChange={changeFee}
          initialMethod={offerFinishWaiver ? undefined : initialMethod}
          finishVisit={offerFinishWaiver}
          onWaiverSelected={onWaiverSelected}
          currency={eligibility.jurisdiction?.currency ?? null}
          stripeForm={offerFinishWaiver ? undefined : stripeForm}
          stripeUnavailable={offerFinishWaiver ? undefined : stripeUnavailable}
          savedCard={savedCardLabel(eligibility.card)}
          preparingCard={preparePending}
          appointmentId={appointmentId}
          isOwner={isOwner}
          settledMethod={settledMethod}
          settledId={settledId}
          settledAmountCents={settledAmountCents}
          settledQuotedCents={settledQuotedCents}
          settledSubtotalCents={settledSubtotalCents}
          saleTax={saleTax}
          defaultAmountCents={
            presentation.prepareFormAmount?.amountCents ??
            settlementQuotedAmountCents
          }
          onRecorded={onSettlementRecorded}
        />
      )}

      {!eligibility.eligible && !activeAttempt && !prepareJustSucceeded &&
        (isNoCardOnly(eligibility.blockingReasons) ? (
          <NoCardOnFilePanel
            settledMethod={settledMethod}
            settledAmountCents={settledAmountCents}
            quotedAmountCents={settlementQuotedAmountCents}
            authoritativelyFree={freeVisit}
          />
        ) : (
          <BlockedPanel reasons={eligibility.blockingReasons} />
        ))}

      {presentation.unavailableExplanationVisible && (
        <p
          data-testid="pricing-blocked"
          className="rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200"
        >
          The payment amount could not be confirmed. Refresh and try again.
        </p>
      )}

      {presentation.freeNoticeServiceName !== null && (
        <p
          data-testid="payment-not-required"
          className="rounded-md border border-neutral-300 bg-neutral-50 p-3 text-xs text-neutral-700 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-300"
        >
          {presentation.freeNoticeServiceName ? `${presentation.freeNoticeServiceName} is free · ` : ""}No payment due.
        </p>
      )}

      {presentation.unresolvedExplanation !== null && (
        <p
          data-testid="pricing-blocked"
          className="rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200"
        >
          {presentation.unresolvedExplanation}
        </p>
      )}

      {((!canOfferSettlement && !offerFinishWaiver) || settledMethod) && stripeForm}

      {eligibility.existingAttempts.length > 1 && (
        <AttemptHistory attempts={eligibility.existingAttempts} />
      )}

    </section>
    </VisitBilledContext.Provider>
    </ReceiptHrefContext.Provider>
  );
}

export function terminalNextStep({ charge, record }: { charge: boolean; record: boolean }): string | null {
  if (charge && record) return "Charge the card again or record cash or e-transfer below.";
  if (record) return "Record cash or e-transfer below.";
  if (charge) return "Charge the card again below.";
  return null;
}

function PreviousTerminalCallout({
  attempt,
  nextStep,
  isOwner,
  focusOnMount = false,
}: {
  attempt: SessionPaymentExistingAttemptSummary;
  nextStep: string | null;
  isOwner: boolean;
  focusOnMount?: boolean;
}) {
  switch (attempt.status) {
    case "failed":
      return <FailedPanel attempt={attempt} nextStep={nextStep} isOwner={isOwner} focusOnMount={focusOnMount} />;
    case "cancelled":
      return <CancelledPanel attempt={attempt} nextStep={nextStep} />;
    case "blocked":
      return <BlockedAttemptPanel attempt={attempt} nextStep={nextStep} />;
    case "expired":
      return <ExpiredAttemptPanel attempt={attempt} />;
    default:
      return null;
  }
}

function isNoCardOnly(reasons: string[]): boolean {
  return reasons.length === 1 && reasons[0] === NO_CARD_ON_FILE_REASON;
}

function NoCardOnFilePanel({
  settledMethod,
  settledAmountCents,
  quotedAmountCents,
  authoritativelyFree,
}: {
  settledMethod: SettlementMethod | null;
  settledAmountCents: number | null;
  quotedAmountCents: number | null;
  authoritativelyFree: boolean;
}) {
  const outstanding =
    settledMethod === "still_owes" ||
    (settledMethod === null && !authoritativelyFree);
  const balanceCents =
    settledMethod === "still_owes" ? settledAmountCents : quotedAmountCents;
  return (
    <div
      data-testid="session-payment-no-card"
      className="rounded-md border border-neutral-300 bg-neutral-50 p-3 text-xs text-neutral-700 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-300"
    >
      <p className="font-medium">No card on file · Nothing has been charged.</p>
      <p className="mt-1">
        Completing and charting this visit does not take a payment.
      </p>
      {outstanding && (
        <p data-testid="session-payment-outstanding" className="mt-1 font-medium">
          {typeof balanceCents === "number" && balanceCents > 0
            ? `Balance outstanding: ${formatCadFromCents(balanceCents)}. No payment has been received.`
            : "Balance outstanding. No payment has been received."}
        </p>
      )}
      {outstanding && (
        <p className="mt-1">
          It stays outstanding until payment is actually received.
        </p>
      )}
    </div>
  );
}

function BlockedPanel({ reasons }: { reasons: string[] }) {
  return (
    <div data-testid="session-payment-blocked" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
      <p className="font-medium">Card payment is not available yet.</p>
      <ul className="mt-2 flex flex-col gap-1">
        {plainCardBlock(reasons).map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </div>
  );
}

function AttemptStatusPanel({
  attempt,
  sessionId,
  clientId,
  isOwner,
  executeAction,
  sendReceiptAction,
  refundAction,
  runChargeVisible,
  bookedCents,
  cancelReadyAction,
  onAmountReopened,
  onChargeFailed,
  onReceiptStarted,
  liveReceipt,
  focusOnMount,
  reopenPending,
}: {
  attempt: SessionPaymentExistingAttemptSummary;
  sessionId: string;
  clientId: string;
  isOwner: boolean;
  executeAction: ExecuteAction;
  sendReceiptAction: SendReceiptAction;
  refundAction: RefundAction;
  runChargeVisible: boolean;
  bookedCents: number | null;
  cancelReadyAction?: CancelReadyAction;
  onAmountReopened: (attemptId: string, previousCents: number) => void;
  onChargeFailed: (attemptId: string) => void;
  onReceiptStarted: (attemptId: string, receipt: PromiseLike<ChargeReceiptNews>) => void;
  liveReceipt: LiveReceipt | null;
  focusOnMount: boolean;
  reopenPending: boolean;
}) {
  switch (attempt.status) {
    case "ready":
      return (
        <ReadyPanel
          attempt={attempt}
          sessionId={sessionId}
          clientId={clientId}
          isOwner={isOwner}
          executeAction={executeAction}
          runChargeVisible={runChargeVisible}
          bookedCents={bookedCents}
          cancelReadyAction={cancelReadyAction}
          onAmountReopened={onAmountReopened}
          onChargeFailed={onChargeFailed}
          onReceiptStarted={onReceiptStarted}
          reopenPending={reopenPending}
        />
      );
    case "pending_stripe":
      return <PendingPanel attempt={attempt} isOwner={isOwner} focusOnMount={focusOnMount} />;
    case "succeeded":
      return (
        <SucceededPanel
          attempt={attempt}
          sessionId={sessionId}
          clientId={clientId}
          isOwner={isOwner}
          sendReceiptAction={sendReceiptAction}
          liveReceipt={liveReceipt}
          refundAction={refundAction}
        />
      );
    case "failed":
      return <FailedPanel attempt={attempt} nextStep={null} isOwner={isOwner} />;
    case "cancelled":
      return <CancelledPanel attempt={attempt} nextStep={null} />;
    case "blocked":
      return <BlockedAttemptPanel attempt={attempt} nextStep={null} />;
    default:
      return <UnknownStatusPanel attempt={attempt} />;
  }
}

const LOST_ANSWER = "The connection dropped before Stripe's answer reached this page.";

function ReadyPanel({
  attempt,
  sessionId,
  clientId,
  isOwner,
  executeAction,
  runChargeVisible,
  bookedCents,
  cancelReadyAction,
  onAmountReopened,
  onChargeFailed,
  onReceiptStarted,
  reopenPending,
}: {
  attempt: SessionPaymentExistingAttemptSummary;
  sessionId: string;
  clientId: string;
  isOwner: boolean;
  executeAction: ExecuteAction;
  runChargeVisible: boolean;
  bookedCents: number | null;
  cancelReadyAction?: CancelReadyAction;
  onAmountReopened: (attemptId: string, previousCents: number) => void;
  onChargeFailed: (attemptId: string) => void;
  onReceiptStarted: (attemptId: string, receipt: PromiseLike<ChargeReceiptNews>) => void;
  reopenPending: boolean;
}) {
  const visitBilled = useContext(VisitBilledContext);
  const receiptHrefFor = useContext(ReceiptHrefContext);
  const [changePending, startChangeTransition] = useTransition();
  const [changeError, setChangeError] = useState<string | null>(null);
  const [confirmExecute, setConfirmExecute] = useState(false);
  const confirmLabelId = useId();
  const runChargeRef = useRef<HTMLButtonElement>(null);
  const cancelConfirmRef = useRef<HTMLButtonElement>(null);
  const returnFocusToRun = useRef(false);
  useEffect(() => {
    if (confirmExecute) cancelConfirmRef.current?.focus();
  }, [confirmExecute]);
  const [executePending, startExecuteTransition] = useTransition();
  const [executeError, setExecuteError] = useState<string | null>(null);
  const [executeBlockingReasons, setExecuteBlockingReasons] = useState<string[]>(
    [],
  );
  const [executeSuccess, setExecuteSuccess] = useState<{
    paymentIntentId: string;
    chargeId: string | null;
  } | null>(null);
  const busy = executePending || changePending || reopenPending;
  useEffect(() => {
    if (confirmExecute || busy || !returnFocusToRun.current) return;
    returnFocusToRun.current = false;
    runChargeRef.current?.focus();
  }, [confirmExecute, busy]);
  const charging = formatMoney(attempt.amountCents, attempt.currency);
  const canChangeAmount =
    cancelReadyAction !== undefined &&
    isOwner &&
    !visitBilled &&
    attempt.stripePaymentIntentId === null &&
    attempt.chargedAt === null;

  if (executeSuccess) {
    return (
      <PaymentSummaryCard
        summary={{
          kind: "paid",
          headline: "Paid",
          tone: "paid",
          amountCents: attempt.amountCents,
          currency: attempt.currency,
        }}
        subLine="Refresh to see the full receipt options."
        receiptHref={receiptHrefFor?.({ kind: "card_charge", attemptId: attempt.id }) ?? null}
      >
        <TechnicalPaymentDetails
          isOwner={isOwner}
          rows={[
            { label: "PaymentIntent", value: executeSuccess.paymentIntentId },
            { label: "Charge", value: executeSuccess.chargeId },
          ]}
        />
      </PaymentSummaryCard>
    );
  }

  return (
    <div className="rounded-md border border-neutral-200 bg-white p-3 dark:border-neutral-800 dark:bg-neutral-950">
      <PaymentSummaryCard
        summary={derivePaymentSummary(attempt)}
        subLine={
          <>
            Prepared <FormattedDateTime iso={attempt.createdAt} /> · not yet
            charged
          </>
        }
      />

      {runChargeVisible && (
      <div
        data-testid="ready-charge-section"
        className="mt-3 flex flex-col gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 dark:border-amber-800 dark:bg-amber-950/30"
      >
        <p className="text-[11px] font-medium uppercase tracking-wider text-amber-900 dark:text-amber-200">
          Charge client
        </p>
        {attempt.taxCents != null && (
          <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
            <CheckoutTaxRows totalCents={attempt.amountCents} taxCents={attempt.taxCents} currency={attempt.currency} />
          </dl>
        )}
        <p
          data-testid="ready-amount-line"
          className="text-sm font-medium tabular-nums text-amber-950 dark:text-amber-100"
        >
          {bookedCents !== null && <>Booked {formatMoney(bookedCents, attempt.currency)} · </>}
          <span className="text-lg font-semibold">Charging {charging}</span>
        </p>
        <p className="text-xs text-amber-900 dark:text-amber-200">
          The client&apos;s saved card will be charged{" "}
          {charging}.
        </p>
        {attempt.currency === null && (
          <p data-testid="attempt-currency-unknown" className="text-xs text-red-700 dark:text-red-400" role="alert">
            The charge currency could not be verified, so this charge cannot be run. Refresh and try again.
          </p>
        )}
        {executeError && (
          <p className="text-xs text-red-700 dark:text-red-400" role="alert">
            {executeError}
          </p>
        )}
        {changeError && (
          <p className="text-xs text-red-700 dark:text-red-400" role="alert">
            {changeError}
          </p>
        )}
        {executeBlockingReasons.length > 0 && (
          <ul className="flex flex-col gap-1 text-xs text-amber-900 dark:text-amber-200">
            {executeBlockingReasons.map((r, idx) => (
              <li key={idx}>{r}</li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <button
            ref={runChargeRef}
            type="button"
            disabled={busy || confirmExecute || attempt.currency === null}
            onClick={() => {
              if (!confirmExecute) {
                setConfirmExecute(true);
                return;
              }
            }}
            className="rounded-md bg-neutral-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-neutral-800 disabled:opacity-50 dark:bg-white dark:text-neutral-900"
          >
            {"Run charge"}
          </button>
          {canChangeAmount && (
            <button
              type="button"
              data-testid="ready-change-amount"
              disabled={busy || confirmExecute}
              onClick={() => {
                if (!cancelReadyAction) return;
                setChangeError(null);
                setExecuteError(null);
                const fd = new FormData();
                fd.set("attempt_id", attempt.id);
                fd.set("session_id", sessionId);
                fd.set("client_id", clientId);
                startChangeTransition(async () => {
                  const r = await cancelReadyAction(fd);
                  if (!r.ok) {
                    setChangeError(r.error);
                    return;
                  }
                  onAmountReopened(attempt.id, r.previousAmountCents);
                });
              }}
              className="rounded-md border border-neutral-400 bg-white px-3 py-1.5 text-xs font-medium text-neutral-800 hover:bg-neutral-50 disabled:opacity-50 dark:border-neutral-600 dark:bg-neutral-950 dark:text-neutral-200"
            >
              {changePending || reopenPending ? "Opening the amount..." : "Change amount"}
            </button>
          )}
        </div>
        {confirmExecute && (
          <div
            data-testid="ready-confirm-step"
            role="group"
            aria-labelledby={confirmLabelId}
            className="flex flex-col gap-2 rounded-md border border-red-300 bg-white p-3 dark:border-red-800 dark:bg-neutral-950"
          >
            <p id={confirmLabelId} aria-live="polite" className="text-sm text-neutral-900 dark:text-neutral-100">
              Charge <span className="font-semibold tabular-nums">{charging}</span> to the client&apos;s saved card now?
            </p>
            <div className="flex flex-wrap items-center justify-end gap-3">
              {!executePending && (
                <button
                  ref={cancelConfirmRef}
                  type="button"
                  onClick={() => {
                    returnFocusToRun.current = true;
                    setConfirmExecute(false);
                  }}
                  className="text-xs underline text-neutral-600 dark:text-neutral-400"
                >
                  Cancel
                </button>
              )}
              <GuardedButton
                data-testid="ready-confirm-charge"
                disabled={attempt.currency === null}
                busy={executePending}
                busyWords="Running charge..."
                words={`Confirm card charge · ${charging}`}
                onClick={() => {
                  setExecuteError(null);
                  setExecuteBlockingReasons([]);
                  setChangeError(null);
                  const fd = new FormData();
                  fd.set("attempt_id", attempt.id);
                  fd.set("session_id", sessionId);
                  fd.set("client_id", clientId);
                  fd.set("confirm_charge", "true");
                  fd.set("expected_currency", attempt.currency ?? "");
                  startExecuteTransition(async () => {
                    let r: Awaited<ReturnType<typeof executeAction>>;
                    try {
                      r = await executeAction(fd);
                    } catch (error) {
                      if (!isServerActionTransportFailure(error)) throw error;
                      setExecuteError(`${LOST_ANSWER} Refresh to see whether the charge went through before you charge again.`);
                      returnFocusToRun.current = true;
                      setConfirmExecute(false);
                      return;
                    }
                    if (r.ok) {
                      emitCheckoutComplete();
                      if (r.receipt) onReceiptStarted(attempt.id, r.receipt);
                      setExecuteSuccess({
                        paymentIntentId: r.stripePaymentIntentId,
                        chargeId: r.stripeChargeId,
                      });
                      setConfirmExecute(false);
                      return;
                    }
                    setExecuteError(r.error);
                    setExecuteBlockingReasons(r.blockingReasons ?? []);
                    returnFocusToRun.current = true;
                    onChargeFailed(attempt.id);
                    setConfirmExecute(false);
                  });
                }}
                className="rounded-md bg-red-700 px-4 py-2 text-sm font-semibold text-white hover:bg-red-800 disabled:opacity-50"
              />
            </div>
          </div>
        )}
      </div>
      )}
    </div>
  );
}

function useFocusOnMount(focusOnMount: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focusOnMount) ref.current?.focus();
  }, [focusOnMount]);
  return ref;
}

function PendingPanel({
  attempt,
  isOwner,
  focusOnMount = false,
}: {
  attempt: SessionPaymentExistingAttemptSummary;
  isOwner: boolean;
  focusOnMount?: boolean;
}) {
  const panelRef = useFocusOnMount(focusOnMount);
  return (
    <div
      ref={panelRef}
      tabIndex={-1}
      data-testid="session-payment-pending"
      className="rounded-md border border-amber-300 bg-amber-50 p-3 outline-hidden focus-visible:ring-2 focus-visible:ring-amber-400 dark:border-amber-800 dark:bg-amber-950/30"
    >
      <PaymentSummaryCard
        summary={derivePaymentSummary(attempt)}
        subLine="Reload in a minute to recheck. It may need manual review if it stays pending."
      >
        <TechnicalPaymentDetails
          isOwner={isOwner}
          rows={[
            { label: "PaymentIntent", value: attempt.stripePaymentIntentId },
          ]}
        />
      </PaymentSummaryCard>
    </div>
  );
}

function SucceededPanel({
  attempt,
  sessionId,
  clientId,
  isOwner,
  sendReceiptAction,
  liveReceipt,
  refundAction,
}: {
  attempt: SessionPaymentExistingAttemptSummary;
  sessionId: string;
  clientId: string;
  isOwner: boolean;
  sendReceiptAction: SendReceiptAction;
  liveReceipt: LiveReceipt | null;
  refundAction: RefundAction;
}) {
  const summary = derivePaymentSummary(attempt);
  const refunded = summary.kind === "refunded";
  const receiptHrefFor = useContext(ReceiptHrefContext);
  return (
    <div
      className={
        summary.kind === "paid" || summary.kind === "paid_receipt_failed"
          ? "rounded-md border border-emerald-200 bg-emerald-50/60 p-3 dark:border-emerald-900/50 dark:bg-emerald-950/20"
          : summary.kind === "refund_review" || summary.kind === "refund_action"
            ? "rounded-md border border-amber-300 bg-amber-50/60 p-3 dark:border-amber-800 dark:bg-amber-950/20"
            : "rounded-md border border-neutral-200 bg-white p-3 dark:border-neutral-800 dark:bg-neutral-950"
      }
    >
      <PaymentSummaryCard
        summary={summary}
        receiptHref={receiptHrefFor?.({ kind: "card_charge", attemptId: attempt.id }) ?? null}
        subLine={
          refunded ? (
            attempt.refundedAt ? (
              <>
                Refunded <FormattedDateTime iso={attempt.refundedAt} />
                {attempt.refundAmountCents != null
                  ? ` · ${formatMoney(attempt.refundAmountCents, attempt.currency)}`
                  : ""}
              </>
            ) : (
              "Refunded"
            )
          ) : attempt.chargedAt ? (
            <FormattedDateTime iso={attempt.chargedAt} />
          ) : undefined
        }
      >
        <ReceiptSubPanel
          attempt={attempt}
          sessionId={sessionId}
          clientId={clientId}
          sendReceiptAction={sendReceiptAction}
          liveReceipt={liveReceipt}
        />

        <RefundSubPanelGate
          attempt={attempt}
          sessionId={sessionId}
          clientId={clientId}
          isOwner={isOwner}
          refundAction={refundAction}
        />

        <TechnicalPaymentDetails
          isOwner={isOwner}
          rows={technicalRowsForAttempt(attempt)}
        />
      </PaymentSummaryCard>
    </div>
  );
}

function ReceiptSubPanel({
  attempt,
  sessionId,
  clientId,
  sendReceiptAction,
  liveReceipt,
}: {
  attempt: SessionPaymentExistingAttemptSummary;
  sessionId: string;
  clientId: string;
  sendReceiptAction: SendReceiptAction;
  liveReceipt: LiveReceipt | null;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [localSent, setLocalSent] = useState<{ emailTo: string } | null>(null);

  const persistedSent = attempt.receiptStatus === "sent";
  const persistedFailed = attempt.receiptStatus === "failed";
  const persistedSending = attempt.receiptStatus === "sending";
  const live = persistedSent || persistedFailed || localSent ? null : liveReceipt;
  const sendingNow = live?.state === "sending";
  const liveSent = live?.state === "sent" ? live : null;
  const unconfirmed = live ? live.state === "unknown" || (live.state === "not_attempted" && persistedSending) : persistedSending && !localSent;

  return (
    <div className="mt-3 flex flex-col gap-2 rounded-md border border-neutral-200 bg-white p-3 dark:border-neutral-700 dark:bg-neutral-950">
      <p className="text-[11px] font-medium uppercase tracking-wider text-neutral-600 dark:text-neutral-400">
        Receipt
      </p>

      {clientId && (
        <PendingLink
          href={receiptViewHref(clientId, attempt.id, sessionId)}
          data-testid="view-receipt"
          className="inline-flex min-h-[44px] items-center justify-center self-start rounded-md border border-neutral-300 bg-white px-4 py-2 text-xs font-medium text-neutral-900 hover:bg-neutral-50 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
        >
          View receipt
        </PendingLink>
      )}

      {sendingNow && <ReceiptStatus line={{ kind: "sending" }} />}

      {(persistedSent || localSent || liveSent) && (
        <ReceiptStatus
          line={{
            kind: "sent",
            masked:
              maskReceiptEmail(localSent?.emailTo ?? liveSent?.emailTo ?? attempt.receiptEmailTo) ||
              null,
          }}
        >
          {attempt.receiptSentAt && !localSent && (
            <p className="text-xs text-neutral-500 dark:text-neutral-400">
              Sent <FormattedDateTime iso={attempt.receiptSentAt} />
            </p>
          )}
        </ReceiptStatus>
      )}

      {persistedFailed && !localSent && (
        <div className="rounded-md border border-red-300 bg-red-50 p-2 text-xs text-red-800 dark:border-red-800 dark:bg-red-950/30 dark:text-red-200">
          <p className="font-medium">Receipt send failed.</p>
          {attempt.receiptFailureMessageSafe && (
            <p className="mt-1">Reason: {attempt.receiptFailureMessageSafe}</p>
          )}
          {attempt.receiptFailureCode && (
            <p className="mt-1 font-mono">Code: {attempt.receiptFailureCode}</p>
          )}
          <p className="mt-1">You can try again below.</p>
        </div>
      )}

      {unconfirmed && (
        <p className="text-xs text-neutral-600 dark:text-neutral-400">
          A receipt send is in flight. Refresh to see the latest state.
        </p>
      )}

      {(error || live?.state === "not_sent") && (
        <p className="text-xs text-red-700 dark:text-red-400" role="alert">
          {error ?? (live?.state === "not_sent" ? live.message : null)}
        </p>
      )}

      {!persistedSent &&
        !persistedSending &&
        !sendingNow &&
        !liveSent &&
        !unconfirmed &&
        !localSent && (
          <>
            <p className="text-xs text-neutral-600 dark:text-neutral-400">
              Sends a Stripe receipt to the client for this charge.
            </p>
            <button
              type="button"
              disabled={pending}
              onClick={() => {
                setError(null);
                const fd = new FormData();
                fd.set("attempt_id", attempt.id);
                fd.set("session_id", sessionId);
                fd.set("client_id", clientId);
                startTransition(async () => {
                  let r: SendReceiptResult;
                  try {
                    r = await sendReceiptAction(fd);
                  } catch (error) {
                    if (!isServerActionTransportFailure(error)) throw error;
                    setError("The connection dropped before the receipt answer reached this page. Refresh to see whether it was sent.");
                    return;
                  }
                  if (r.ok) {
                    setLocalSent({ emailTo: r.emailTo });
                    return;
                  }
                  setError(r.error);
                });
              }}
        className="inline-flex min-h-[44px] items-center justify-center self-start rounded-md bg-neutral-900 px-4 py-2 text-xs font-medium text-white hover:bg-neutral-800 disabled:opacity-50 dark:bg-white dark:text-neutral-900"
            >
              {pending ? "Sending receipt..." : "Send receipt"}
            </button>
          </>
        )}
    </div>
  );
}

const VisitBilledContext = createContext(false);
export type ReceiptHrefFor = (payment: { kind: "card_charge"; attemptId: string }) => string | null;
const ReceiptHrefContext = createContext<ReceiptHrefFor | null>(null);

function RefundSubPanelGate(props: RefundSubPanelProps) {
  const billed = useContext(VisitBilledContext);
  if (billed) {
    return <p className="text-sm text-neutral-700 dark:text-neutral-300" data-testid="refund-moved-to-split">This visit is paid through the visit bill. Refund a payment from Payments for this visit (open Quick checkout from the calendar or dashboard).</p>;
  }
  return <RefundSubPanel {...props} />;
}

type RefundSubPanelProps = {
  attempt: SessionPaymentExistingAttemptSummary;
  sessionId: string;
  clientId: string;
  isOwner: boolean;
  refundAction: RefundAction;
};

function RefundSubPanel({
  attempt,
  sessionId,
  clientId,
  isOwner,
  refundAction,
}: {
  attempt: SessionPaymentExistingAttemptSummary;
  sessionId: string;
  clientId: string;
  isOwner: boolean;
  refundAction: RefundAction;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [localRefunded, setLocalRefunded] = useState<{
    stripeRefundId: string;
    refundedAt: string;
    refundAmountCents: number;
  } | null>(null);

  const display = refundDisplayState({
    chargeStatus: attempt.status,
    amountCents: attempt.amountCents,
    refundStatus: attempt.refundStatus,
    refundAmountCents: attempt.refundAmountCents,
    providerRefundStatus: attempt.stripeRefundStatus,
    stripeRefundId: attempt.stripeRefundId,
    cumulativeFullRefundVerified: attempt.cumulativeFullRefundVerified,
  });
  const persistedNeedsReview = display.kind === "needs_review";
  const persistedSucceeded = display.kind === "refunded";
  const persistedPending = display.kind === "pending";
  const persistedNeedsAction = display.kind === "needs_action";
  const persistedUnclear = display.kind === "unclear";
  const persistedFailed = display.kind === "failed";

  const refundAmountFormatted = formatMoney(attempt.amountCents, attempt.currency);

  return (
    <div className="mt-3 flex flex-col gap-2 rounded-md border border-neutral-200 bg-white p-3 dark:border-neutral-700 dark:bg-neutral-950">
      <p className="text-[11px] font-medium uppercase tracking-wider text-neutral-600 dark:text-neutral-400">
        Refund
      </p>

      {(persistedSucceeded || localRefunded) && (
        <div className="rounded-md border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
          <p className="font-medium">Refund succeeded.</p>
          <p className="mt-1">
            Amount refunded:{" "}
            {formatMoney(
              localRefunded?.refundAmountCents ??
                attempt.refundAmountCents ??
                attempt.amountCents,
              attempt.currency,
            )}
          </p>
          {(localRefunded?.refundedAt ?? attempt.refundedAt) && (
            <p className="mt-1">
              Refunded:{" "}
              <FormattedDateTime
                iso={
                  (localRefunded?.refundedAt ??
                    attempt.refundedAt ??
                    "") as string
                }
              />
            </p>
          )}
        </div>
      )}

      {persistedPending && !localRefunded && (
        <div className="rounded-md border border-neutral-300 bg-neutral-50 p-2 text-xs text-neutral-700 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-300">
          <p className="font-medium">Refund pending.</p>
          <p className="mt-1">
            This may need manual review if it stays pending. Refresh to see
            the latest state.
          </p>
        </div>
      )}

      {persistedNeedsAction && !localRefunded && (
        <div className="rounded-md border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
          <p className="font-medium">{REFUND_ACTION_HEADING}.</p>
          <p className="mt-1">Stripe has not finished this refund. Do not refund again.</p>
        </div>
      )}

      {(persistedNeedsReview || persistedUnclear) && !localRefunded && (
        <div className="rounded-md border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
          <p className="font-medium">{REFUND_REVIEW_HEADING}.</p>
          {persistedNeedsReview ? (
            <p className="mt-1">
              Stripe has a record of a refund here that we could not confirm. The studio owner must review it before
              another refund is started.
            </p>
          ) : (
            <p className="mt-1">
              Our record and Stripe do not agree. Do not refund again until the studio owner has reviewed this.
            </p>
          )}
        </div>
      )}

      {persistedFailed && !localRefunded && (
        <div className="rounded-md border border-red-300 bg-red-50 p-2 text-xs text-red-800 dark:border-red-800 dark:bg-red-950/30 dark:text-red-200">
          <p className="font-medium">Refund failed.</p>
          <p className="mt-1">You can try again below.</p>
        </div>
      )}

      {error && (
        <p className="text-xs text-red-700 dark:text-red-400" role="alert">
          {error}
        </p>
      )}

      {isOwner &&
        display.mayStartRefund &&
        !localRefunded && (
          <>
            <p className="text-xs text-neutral-600 dark:text-neutral-400">
              This creates a Stripe refund for this charge on the studio&apos;s
              connected account.
            </p>
            {!confirming ? (
              <button
                type="button"
                disabled={pending || attempt.currency === null}
                onClick={() => setConfirming(true)}
        className="inline-flex min-h-[44px] items-center justify-center self-start rounded-md bg-neutral-900 px-4 py-2 text-xs font-medium text-white hover:bg-neutral-800 disabled:opacity-50 dark:bg-white dark:text-neutral-900"
              >
                Refund charge
              </button>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <GuardedButton
                  disabled={attempt.currency === null}
                  busy={pending}
                  busyWords="Refunding charge..."
                  words={`Confirm: refund charge (${refundAmountFormatted})`}
                  onClick={() => {
                    setError(null);
                    const fd = new FormData();
                    fd.set("attempt_id", attempt.id);
                    fd.set("session_id", sessionId);
                    fd.set("client_id", clientId);
                    fd.set("expected_currency", attempt.currency ?? "");
                    startTransition(async () => {
                      let r: Awaited<ReturnType<RefundAction>>;
                      try {
                        r = await refundAction(fd);
                      } catch (error) {
                        if (!isServerActionTransportFailure(error)) throw error;
                        setError(`${LOST_ANSWER} Refresh to see whether the refund went through before you refund again.`);
                        setConfirming(false);
                        return;
                      }
                      if (r.ok) {
                        setLocalRefunded({
                          stripeRefundId: r.stripeRefundId,
                          refundedAt: r.refundedAt,
                          refundAmountCents: r.refundAmountCents,
                        });
                        setConfirming(false);
                        return;
                      }
                      setError(r.error);
                      setConfirming(false);
                    });
                  }}
                  className="rounded-md bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50"
                />
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => {
                    setConfirming(false);
                    setError(null);
                  }}
                  className="rounded-md border border-neutral-300 bg-white px-3 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-50 disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-300"
                >
                  Cancel
                </button>
              </div>
            )}
          </>
        )}
    </div>
  );
}

function FailedPanel({
  attempt,
  nextStep,
  isOwner,
  focusOnMount = false,
}: {
  attempt: SessionPaymentExistingAttemptSummary;
  nextStep: string | null;
  isOwner: boolean;
  focusOnMount?: boolean;
}) {
  const panelRef = useFocusOnMount(focusOnMount);
  return (
    <div
      ref={panelRef}
      tabIndex={-1}
      data-testid="session-payment-failed"
      className="rounded-md border border-red-200 bg-red-50/70 p-3 outline-hidden focus-visible:ring-2 focus-visible:ring-red-400 dark:border-red-900/50 dark:bg-red-950/20"
    >
      <PaymentSummaryCard
        summary={derivePaymentSummary(attempt)}
        subLine={
          <>
            {humanChargeFailure(attempt.failureCode)}
            {attempt.failedAt && (
              <>
                {" "}
                (<FormattedDateTime iso={attempt.failedAt} />)
              </>
            )}
          </>
        }
      >
        {nextStep && (
          <p className="text-xs text-neutral-600 dark:text-neutral-400">
            {nextStep}
          </p>
        )}
        <TechnicalPaymentDetails
          isOwner={isOwner}
          rows={technicalRowsForAttempt(attempt)}
        />
      </PaymentSummaryCard>
    </div>
  );
}

function CancelledPanel({
  attempt,
  nextStep,
}: {
  attempt: SessionPaymentExistingAttemptSummary;
  nextStep: string | null;
}) {
  return (
    <div className="rounded-md border border-neutral-300 bg-neutral-50 p-3 text-xs text-neutral-700 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-300">
      <p className="font-medium">Session payment cancelled.</p>
      <p className="mt-1">
        Amount: {formatMoney(attempt.amountCents, attempt.currency)}
        {" · "}
        Prepared: <FormattedDateTime iso={attempt.createdAt} />
      </p>
      {nextStep && <p className="mt-1">{nextStep}</p>}
    </div>
  );
}

function ExpiredAttemptPanel({
  attempt,
}: {
  attempt: SessionPaymentExistingAttemptSummary;
}) {
  return (
    <div data-testid="session-payment-expired" className="rounded-md border border-neutral-300 bg-neutral-50 p-3 text-xs text-neutral-700 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-300">
      <p className="font-medium">Expired</p>
      <p className="mt-1">
        Amount: {formatMoney(attempt.amountCents, attempt.currency)}
        {" · "}
        Prepared: <FormattedDateTime iso={attempt.createdAt} />
      </p>
      <p className="mt-1">This charge was never sent, so it expired after 24 hours. Nothing was taken.</p>
      <a href="#session-payment-prepare" className="mt-2 inline-block font-medium underline underline-offset-2">
        Prepare a new charge
      </a>
    </div>
  );
}

function BlockedAttemptPanel({
  attempt,
  nextStep,
}: {
  attempt: SessionPaymentExistingAttemptSummary;
  nextStep: string | null;
}) {
  return (
    <div className="rounded-md border border-neutral-300 bg-neutral-50 p-3 text-xs text-neutral-700 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-300">
      <p className="font-medium">Session payment blocked.</p>
      <p className="mt-1">
        Amount: {formatMoney(attempt.amountCents, attempt.currency)}
        {" · "}
        Prepared: <FormattedDateTime iso={attempt.createdAt} />
      </p>
      {nextStep && <p className="mt-1">{nextStep}</p>}
    </div>
  );
}

function UnknownStatusPanel({
  attempt,
}: {
  attempt: SessionPaymentExistingAttemptSummary;
}) {
  return (
    <div className="rounded-md border border-neutral-300 bg-neutral-50 p-3 text-xs text-neutral-700 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-300">
      <p className="font-medium">Session payment status: {attempt.status}</p>
      <p className="mt-1">
        Amount: {formatMoney(attempt.amountCents, attempt.currency)}
        {" · "}
        Created: <FormattedDateTime iso={attempt.createdAt} />
      </p>
    </div>
  );
}

function PrepareForm({
  focusAmountOnMount = false,
  finalAmount,
  reason,
  onAmountChange,
  onReasonChange,
  confirmWaiver,
  sessionId,
  eligibility,
  amount,
  isOwner,
  pending,
  error,
  noChargeRequired,
  blockingReasons,
  saleTax = null,
  onSubmit,
}: {
  focusAmountOnMount?: boolean;
  finalAmount: string;
  reason: string;
  onAmountChange: (value: string) => void;
  onReasonChange: (value: string) => void;
  confirmWaiver: boolean;
  sessionId: string;
  eligibility: Extract<SessionPaymentEligibility, { eligible: true }>;
  amount: ResolvedSessionPaymentAmount;
  isOwner: boolean;
  pending: boolean;
  error: string | null;
  noChargeRequired: string | null;
  blockingReasons: string[];
  saleTax?: AppointmentSaleTax | null;
  onSubmit: (formData: FormData) => void;
}) {
  const amountInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (focusAmountOnMount) amountInputRef.current?.focus();
  }, [focusAmountOnMount]);
  const submitWords = confirmWaiver ? "Record waiver" : "Review card charge";
  const press = usePressGuard(submitWords, pending);
  const parsed = parseCadAmountToCents(
    finalAmount,
    SESSION_PAYMENT_AMOUNT_CEILING_CENTS,
  );
  const finalCents = parsed.ok ? parsed.cents : null;
  const isZero = finalCents === 0;
  const feeLabel = saleTax?.kind === "taxed" ? "Fee before tax" : "Final charge";
  const breakdown = saleTax?.kind === "taxed" && finalCents !== null && !isZero
    ? saleTaxBreakdown(finalCents, saleTax) : null;
  const isAdjusted =
    finalCents !== null && finalCents !== amount.amountCents && !isZero;

  const untouched = finalAmount.trim() === centsToAmountInputValue(amount.amountCents);
  const blank = finalAmount.trim().length === 0;
  const differsFromReference =
    confirmWaiver || (!untouched && !blank && !isZero && finalCents !== amount.amountCents);

  return (
    <form
      id="session-payment-prepare"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        fd.set("session_id", sessionId);
        onSubmit(fd);
      }}
      className="flex flex-col gap-3"
    >
      {error && (
        <p className="text-xs text-red-700 dark:text-red-400" role="alert">
          {error}
        </p>
      )}
      {noChargeRequired && isZero && (
        <p
          data-testid="no-charge-required"
          className="rounded-md border border-neutral-300 bg-neutral-50 p-3 text-xs text-neutral-700 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-300"
          role="status"
        >
          {noChargeRequired}
        </p>
      )}
      {blockingReasons.length > 0 && (
        <ul className="flex flex-col gap-1 rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
          {blockingReasons.map((r, idx) => (
            <li key={idx}>{r}</li>
          ))}
        </ul>
      )}

      <div className="flex flex-col gap-0.5">
        <span className="text-[11px] uppercase tracking-wider text-neutral-500">
          Booked service
        </span>
        <span className="text-xs text-neutral-700 dark:text-neutral-300">
          {amount.serviceName}
          {amount.durationMinutes != null && ` · ${amount.durationMinutes} min`}
          {" · "}
          <span data-testid="authoritative-amount" className="tabular-nums">
            {formatCadFromCents(amount.amountCents)}
          </span>
        </span>
        <input
          type="hidden"
          name="expected_amount_cents"
          value={String(amount.amountCents)}
        />
        <input
          type="hidden"
          name="expected_currency"
          data-testid="expected-currency"
          value={eligibility.jurisdiction.currency}
        />
        <div className="flex flex-col gap-0.5 text-[11px] text-neutral-500">
          {amount.source === "custom_pricing" ? (
            <>
              <span data-testid="amount-source">
                Client-specific price for this service.
              </span>
              {amount.customPricingNote && (
                <span>Custom pricing reminder: {amount.customPricingNote}</span>
              )}
            </>
          ) : (
            <span data-testid="amount-source">Booked service price.</span>
          )}
        </div>
      </div>

      <label className="flex flex-col gap-1">
        <span className="text-[11px] uppercase tracking-wider text-neutral-500">
          {feeLabel} ({currencyLabel(eligibility.jurisdiction.currency)})
        </span>
        <input
          ref={amountInputRef}
          type="text"
          name="final_amount_dollars"
          data-testid="final-charge-input"
          aria-label={`${feeLabel} in ${currencyName(eligibility.jurisdiction.currency)}`}
          value={finalAmount}
          onChange={(e) => { press.changedByPerson(); onAmountChange(e.target.value); }}
          inputMode="decimal"
          autoComplete="off"
          maxLength={16}
          className="min-h-[44px] rounded-md border border-neutral-300 bg-white px-3 py-2 text-lg font-medium tabular-nums outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950"
        />
        <span className="text-[11px] text-neutral-500">
          Change this for a discount, product/add-on, or other adjustment.
        </span>
      </label>

      {isAdjusted && (
        <p
          data-testid="checkout-adjustment-delta"
          className="text-[11px] text-neutral-600 dark:text-neutral-400"
        >
          Adjusted from {formatCadFromCents(amount.amountCents)} to{" "}
          {formatCadFromCents(finalCents)}
        </p>
      )}

      {breakdown && (
        <dl data-testid="checkout-tax-breakdown" aria-live="polite" aria-atomic="true"
          className="grid grid-cols-[1fr_auto] items-baseline gap-x-4 gap-y-1 rounded-md bg-neutral-50 p-3 text-sm dark:bg-neutral-900">
          <CheckoutTaxRows {...breakdown} currency={eligibility.jurisdiction.currency} />
          <dt className="mt-1 font-semibold">Card total</dt>
          <dd className="text-right text-lg font-semibold tabular-nums">
            {formatMoney(breakdown.totalCents, eligibility.jurisdiction.currency)}
          </dd>
        </dl>
      )}

      {saleTax?.kind === "refused" && (
        <p data-testid="checkout-tax-refused" role="status" className="text-xs text-amber-800 dark:text-amber-300">
          {saleTax.message}
        </p>
      )}

      {isZero && (
        <p
          data-testid="zero-charge-hint"
          role="status"
          aria-live="polite"
          className="rounded-md border border-neutral-300 bg-neutral-50 p-2 text-[11px] text-neutral-700 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-300"
        >
          {confirmWaiver ? "No payment will be taken." : "No charge is required at $0.00. Nothing will be prepared."}
        </p>
      )}

      {differsFromReference &&
        (isOwner ? (
          <label className="flex flex-col gap-1">
            <span className="text-[11px] uppercase tracking-wider text-neutral-500">
              Reason for adjustment
            </span>
            <input
              type="text"
              name="adjustment_reason"
              data-testid="adjustment-reason-input"
              aria-label="Reason for adjustment"
              required
              value={reason}
              onChange={(e) => onReasonChange(e.target.value)}
              maxLength={SESSION_PAYMENT_ADJUSTMENT_REASON_MAX_LENGTH}
              placeholder="Client discount, aftercare product, package adjustment…"
              className="min-h-[44px] rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950"
            />
            <span className="text-[11px] text-neutral-500">
              Recorded with this payment so the adjusted total is explainable
              later.
            </span>
          </label>
        ) : (
          <p
            data-testid="owner-only-amount-hint"
            role="status"
            aria-live="polite"
            className="rounded-md border border-amber-300 bg-amber-50 p-2 text-[11px] text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200"
          >
            {OWNER_ONLY_AMOUNT_ERROR}
          </p>
        ))}

      {!confirmWaiver && <label className="flex flex-col gap-1">
        <span className="text-[11px] uppercase tracking-wider text-neutral-500">
          Internal note (optional)
        </span>
        <textarea
          name="internal_note"
          rows={3}
          maxLength={SESSION_PAYMENT_INTERNAL_NOTE_MAX_LENGTH}
          placeholder="Optional note explaining the session payment (visible only to studio members)."
          className="rounded-md border border-neutral-300 bg-white px-2 py-1.5 text-sm outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950"
        />
      </label>}

      {!confirmWaiver && <div className="flex flex-col gap-1 rounded-md border border-neutral-200 bg-neutral-50 p-2 text-[11px] text-neutral-600 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-400">
        <p>
          Card authorization v{eligibility.cardAuthorization.templateVersion}{" "}
          signed{" "}
          <FormattedDateTime iso={eligibility.cardAuthorization.signedAt} />.
        </p>
        <p>
          You will review and confirm this amount before your client’s card is charged.
        </p>
      </div>}

      <button
        type="submit"
        disabled={pending}
        {...(confirmWaiver ? press.buttonProps : undefined)}
        onClick={(e) => { if (confirmWaiver && !press.accepts()) e.preventDefault(); }}
        className="inline-flex min-h-[44px] items-center justify-center self-start rounded-md bg-neutral-900 px-4 py-2 text-xs font-medium text-white hover:bg-neutral-800 disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50 dark:bg-white dark:text-neutral-900"
      >
        {pending ? (confirmWaiver ? "Recording..." : "Preparing...") : submitWords}
      </button>
      {confirmWaiver && <span role="status" className="sr-only">{press.announcement}</span>}
    </form>
  );
}

function AttemptHistory({
  attempts,
}: {
  attempts: readonly SessionPaymentExistingAttemptSummary[];
}) {
  return (
    <details className="text-[11px] text-neutral-500">
      <summary className="cursor-pointer">
        Earlier attempts ({attempts.length})
      </summary>
      <ul className="mt-2 flex flex-col gap-1">
        {attempts.map((a) => (
          <li key={a.id} className="flex flex-wrap items-center gap-2">
            <code className="text-[10px]">{a.id.slice(0, 8)}</code>
            <span>{STATUS_LABEL[a.status] ?? a.status}</span>
            <span>{formatMoney(a.amountCents, a.currency)}</span>
            <FormattedDateTime iso={a.createdAt} />
            {a.failureCode && (
              <span className="font-mono">code: {a.failureCode}</span>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}
