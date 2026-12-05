"use client";

import type { HistoryLine } from "@/lib/billing/visit-payments-core";
import { VisitMoneyBlock } from "@/components/visit-money-block";
import type { VisitMoneySummary } from "@/lib/billing/visit-money";
import type { PaymentCurrency } from "@/lib/billing/payment-jurisdiction";
import { refundDisplayState } from "@/lib/billing/refund-display-state";
import { createContext, useContext, useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { checkoutDraftAmount, useCheckoutFeeDraft, waivedVisitData, type CheckoutFeeDraft } from "@/components/checkout-fee-fields";
import { waiveAppointmentFeeAction } from "@/app/(app)/appointment-settlement-actions";
import type { CheckoutMethod } from "@/components/checkout-method-picker";
import type {
  SessionPaymentEligibility,
  SessionPaymentExistingAttemptSummary,
} from "@/lib/billing/session-payment-types";
import type {
  ResolvedSessionPaymentAmount,
  SessionPaymentAmountResult,
} from "@/lib/billing/session-payment-amount";
import { decideSessionPaymentPresentation } from "@/lib/billing/ready-control-permission";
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
import type { SettlementMethod } from "@/lib/billing/settlement-types";

type PrepareResult =
  | { ok: true; attemptId: string }
  | {
      ok: false;
      error: string;
      blockingReasons?: string[];
      // F-PAY-002. A $0.00 checkout prepares nothing, but nothing is wrong, so
      // the card renders it calmly rather than as a red validation failure.
      noChargeRequired?: boolean;
    };

type ExecuteResult =
  | {
      ok: true;
      outcome: "succeeded";
      stripePaymentIntentId: string;
      stripeChargeId: string | null;
    }
  | {
      ok: false;
      outcome: string;
      error: string;
      blockingReasons?: string[];
      failureCode?: string | null;
    };

// PR #175. SendPaymentReceiptActionResult shape; the card consumes
// the discriminated union directly so the per-outcome copy on the
// succeeded panel can branch on the reason. The string union is
// loose on purpose: any future outcome added to the action layer
// renders as a generic failure message rather than crashing.
type SendReceiptResult =
  | { ok: true; outcome: "sent"; emailTo: string }
  | {
      ok: false;
      outcome: string;
      error: string;
      emailTo?: string;
      sentAt?: string | null;
    };

type PrepareAction = (formData: FormData) => Promise<PrepareResult>;
type ExecuteAction = (formData: FormData) => Promise<ExecuteResult>;
type SendReceiptAction = (formData: FormData) => Promise<SendReceiptResult>;

// PR #178. RefundPaymentActionResult shape; the card consumes the
// discriminated union directly so the per-outcome copy on the
// refund sub-panel can branch on the reason. Loose string union on
// the failure outcome lets a future action-level reason render as
// a generic failure message rather than crashing the UI.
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

// PR #172 + #173 + #174. Practitioner-only session payment surface.
// Renders one of three top-level branches resolved server-side by
// getSessionPaymentEligibility:
//
//   * No active attempt + eligible -> the prepare form (PR #172).
//   * No active attempt + blocked  -> a calm list of blocking
//                                     reasons (PR #172).
//   * Active attempt exists       -> a status-specific panel driven
//                                    by the persisted row, so the
//                                    full state survives a page
//                                    refresh (PR #174 hardening).
//
// PR #174 was the UX hardening pass after PR #173 shipped Stripe
// test-mode execution. Before #174 the card relied on React local
// state (executeSuccess / success) to show the PaymentIntent id
// immediately after Run charge; that state was lost on
// refresh, leaving the practitioner with a bare "Succeeded" label
// and no Stripe ids. The fix is two-part:
//   1. lib/billing/session-payment-eligibility.ts SELECT widened to
//      carry stripe_payment_intent_id, stripe_charge_id,
//      charged_at, failed_at, failure_code, failure_message_safe.
//   2. The card now dispatches on attempt.status with dedicated
//      ReadyPanel / PendingPanel / SucceededPanel / FailedPanel /
//      CancelledPanel / BlockedPanel components (mirrors the
//      ManualFeeChargeCard precedent from PR #146). The status
//      panel is the single source of truth for what the
//      practitioner sees about the persisted row; React local
//      state is used only for in-session feedback during the
//      prepare and execute submit/transition.
//
// What this card does NOT do:
//   * No Stripe charge create. The execute action talks to the
//     allowlisted Stripe SDK call site in
//     lib/billing/session-payment-charge.ts. The refund action
//     talks to the SEPARATE allowlisted Stripe refund call site
//     in lib/billing/payment-refund.ts (PR #178). The card
//     itself is a render surface; it only dispatches to the
//     actions it receives as props.
//   * No webhook handler logic.
//   * No "Pay now" affordance. No "Charge card" affordance. No
//     "Collect payment" label. The only money-moving button is
//     Run charge, which is framed per the deployment mode
//     mode.
//   * No client-facing surface. Sessions are practitioner-only.
//   * No receipt claim. The succeeded panel explicitly notes
//     "No receipt was sent in this PR."
//   * No live-payment claim. Every reference to a successful
//     charge uses "Charge succeeded," never "Payment
//     complete" or "Live payment."

// Nullable wrapper over THE shared money formatter. Delegating rather than
// re-implementing keeps the amount in the prepare form, the amount in the
// charge confirmation and the amount written into the adjustment audit note
// from drifting apart by a rounding style.
function formatCadFromCents(cents: number | null): string {
  if (cents == null) return "";
  return formatCents(cents);
}

// PR #174. Status labels reflect the persisted row's actual state
// after PR #173 shipped execution. Before PR #174 the 'ready' label
// said "Prepared (ready to charge in a future PR)" which was already
// stale once PR #173 added the charge action; the label is now
// honest about what 'ready' means in the post-execute world.
const STATUS_LABEL: Record<string, string> = {
  ready: "Ready",
  pending_stripe: "Pending Stripe",
  succeeded: "Succeeded",
  failed: "Failed",
  cancelled: "Cancelled",
  blocked: "Blocked",
};

// Active statuses match the PR #172 duplicate-protection set
// (payment_charge_attempts_active_session_payment_uniq partial
// unique). A row in one of these statuses takes the active-attempt
// slot, blocks a new prepare, and drives the main status panel.
// failed / cancelled / blocked rows are TERMINAL but DO NOT block a
// new prepare; the PR #174 patch separates "active attempt drives
// the main panel" from "latest historical attempt for context" so a
// failed row no longer leaves the practitioner in a dead end (no
// Run button + no Prepare form).
const ACTIVE_STATUSES = new Set([
  "ready",
  "pending_stripe",
  "succeeded",
]);
// Terminal-non-success statuses that should NOT take over the
// main slot but DO surface a small callout above the Prepare
// form so the practitioner sees why they are preparing a new
// attempt.
const TERMINAL_RETRY_STATUSES = new Set([
  "failed",
  "cancelled",
  "blocked",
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
  settlementQuotedAmountCents = null,
  canRecordSettlement = true,
  visitBilled = false,
  billedMoney = null,
  billedStillToCollectCents = null,
  billedEntries,
  billedCurrency = null,
  onSettlementRecorded,
  initialMethod,
  initialFeeDraft,
  onDraftObserved,
  prepareAction,
  executeAction,
  sendReceiptAction,
  refundAction,
}: {
  sessionId: string;
  clientId: string;
  eligibility: SessionPaymentEligibility;
  // Server-derived studio-owner flag (trusted; from practitioner.role on the
  // session page). Gates the owner-only Technical payment details disclosure +
  // the Refund button (refunds are ALSO server-side owner-only, unchanged).
  isOwner?: boolean;
  // PAY-SETTLE / 0187. The appointment this session belongs to, when the
  // caller knows it. Its PRESENCE is what enables the settlement controls: a
  // disposition is a fact about a VISIT, and without an appointment there is
  // nothing to attest about. Absent -> the card renders exactly as before.
  appointmentId?: string | null;
  // The live attested disposition, when one exists. Server-resolved.
  settledMethod?: SettlementMethod | null;
  // The live record's id; lets the owner correct exactly that record.
  settledId?: string | null;
  settledAmountCents?: number | null;
  settledQuotedCents?: number | null;
  // The appointment-resolved price, available with or without a session.
  settlementQuotedAmountCents?: number | null;
  // The UI's copy of the database's own rule: only a COMPLETED appointment can
  // carry a disposition. Defaults true so the session page, which only renders
  // this card for a real session, is unchanged.
  canRecordSettlement?: boolean;
  /** HON-123: the visit has a split-payments bill: the whole-payment refund control is withdrawn (refunds go through the split panel). */
  visitBilled?: boolean;
  /** A billed visit's Collected / Refunded / Net (owner only), shown in place of the single card payment's "Paid". */
  billedMoney?: VisitMoneySummary | null;
  /** A billed visit's "Still to collect" (same figure as checkout), shown under Net. */
  billedStillToCollectCents?: number | null;
  /** The visit's itemised payment entries (Stripe TEST-mode ones are labelled on the entry). */
  billedEntries?: ReadonlyArray<HistoryLine>;
  billedCurrency?: PaymentCurrency | null;
  // Pass-through to AppointmentSettlementControls, and the ONLY refresh-shaped
  // prop this card accepts.
  //
  // It is not a wrapper around any payment action and it changes nothing about
  // prepare / execute / receipt / refund, which keep their own arrangement.
  // QuickCheckoutModal supplies a silent context refetch here because its view
  // lives in CLIENT state that a server re-render does not reach; the session
  // detail page omits it entirely and relies on the ordinary server refresh.
  onSettlementRecorded?: () => void | Promise<void>;
  initialMethod?: CheckoutMethod;
  initialFeeDraft?: CheckoutFeeDraft;
  /** Tells a parent (the quick checkout) the fee draft as it stands, so a split bill is made at the reviewed fee. Observation only. */
  onDraftObserved?: (draft: CheckoutFeeDraft | undefined) => void;
  // PR #200: resolved booked-service / custom-pricing default for the
  // prepare form's amount field. Display default only; the field
  // stays editable and the prepare action re-validates the submitted
  // amount. Null keeps the pre-#200 behavior.
  // The server's pricing decision for this session (resolved or blocked).
  amountResult?: SessionPaymentAmountResult | null;
  prepareAction: PrepareAction;
  executeAction: ExecuteAction;
  sendReceiptAction: SendReceiptAction;
  refundAction: RefundAction;
}) {
  // PR #181. router.refresh() is called after a successful prepare
  // so the persisted row catches up immediately. Without it the
  // local prepareJustSucceeded banner is the only feedback the
  // practitioner has until they reload the page; the banner is
  // truthful at that moment but stays stale once the persisted
  // row advances past 'ready'.
  const router = useRouter();
  // In-session feedback only. After refresh the persisted row drives
  // the rendering; these are confined to the same page-load.
  const [prepareError, setPrepareError] = useState<string | null>(null);
  // Separate from prepareError on purpose: "no charge is required at $0.00" is
  // a factual outcome, not a mistake to correct, and rendering it in the red
  // alert would tell Chloe she did something wrong when she did not.
  const [prepareNoCharge, setPrepareNoCharge] = useState<string | null>(null);
  const [prepareBlockingReasons, setPrepareBlockingReasons] = useState<string[]>(
    [],
  );
  const [preparePending, startPrepareTransition] = useTransition();
  const [prepareJustSucceeded, setPrepareJustSucceeded] = useState<
    { attemptId: string } | null
  >(null);

  // PR #174 patch. activeAttempt is the row in ready /
  // pending_stripe / succeeded that BLOCKS a new prepare and drives
  // the main status panel. A failed / cancelled / blocked row is
  // NOT an active attempt; the practitioner must be free to prepare
  // a new one. latestHistoricalAttempt is purely for the
  // "previous attempt failed/cancelled" callout that sits above
  // the Prepare form when there is no active attempt but at least
  // one prior row exists.
  const activeAttempt =
    eligibility.existingAttempts.find((a) =>
      ACTIVE_STATUSES.has(a.status),
    ) ?? null;
  const latestHistoricalAttempt =
    eligibility.existingAttempts[0] ?? null;
  // PAY-SETTLE / 0187. WHETHER HONE STILL HOLDS CARD MONEY — which is a
  // different question from "is there an active attempt".
  //
  // A fully refunded charge keeps `status = 'succeeded'` forever (the card fact
  // is history and is never rewritten), so it stays an `activeAttempt` and used
  // to hide the settlement controls permanently. But the money went BACK: the
  // SQL deliberately permits recording that the client then paid cash, and the
  // UI has to agree or there is no route to record the replacement payment at
  // all — the dashboard just says "Refunded" forever.
  //
  // FULL MEANS FULL, IN CENTS. `refundStatus === "succeeded"` says a refund
  // succeeded, not that all of it went back; the schema allows
  // refundAmountCents < amountCents. A PARTIAL refund therefore still counts as
  // money held, exactly as the database computes it, so nobody can be recorded
  // as paying cash for money the studio is still holding on a card.
  // R1 (Insurance F3): the same reading as the refund panel, so settlement controls open only when our column AND the
  // provider's agree the whole charge went back. A disagreement or an unknown keeps the card money HELD.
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
  // FREE-01 / review 3777045531. Freeness is a property of the CURRENT price,
  // not of whether a prepare form happens to be showing. A positive-price
  // attempt already in `ready` sets showPrepareForm false, so gating the free
  // notice on it left the AttemptStatusPanel still offering Run charge for a
  // visit every other surface now calls "No payment required".
  // Reviews 3780456783 / 3780746701. The complete PRICING-DEPENDENT
  // presentation decision lives in lib/billing/ready-control-permission, and
  // this component reads its fields rather than interpreting any price itself.
  // That is the precise claim: the card still owns branches of its own,
  // attempt existence, status panel dispatch, the previous-terminal callout,
  // prepareJustSucceeded, the eligibility BlockedPanel and local
  // submit/pending/error state, none of which interpret a price.
  // Card-local NARROWING, not a decision. PrepareForm needs the eligible
  // variant of the eligibility union, and the old
  // `showPrepareForm && resolvedAmount` gate happened to supply that narrowing
  // as a side effect. Eligibility is not pricing, so it stays here; whether the
  // form renders at all is decided by presentation.prepareFormAmount.
  const eligibleDetails = eligibility.eligible ? eligibility : null;

  const presentation = decideSessionPaymentPresentation({
    attemptStatus: activeAttempt?.status ?? null,
    amountResult: amountResult ?? null,
    settlementQuotedAmountCents,
    hasSettlement: settledMethod !== null,
    showPrepareForm,
  });
  // Current pricing governs whether a READY attempt may still act. It never
  // erases money that has already moved: pending_stripe and succeeded keep
  // their panel, receipt and refund controls regardless of today's price.
  // F-PAY-001: there is no "suggested" amount any more. Either the server
  // resolved ONE authoritative amount, or preparation is blocked with a reason.
  // The historical session price is NOT a pricing authority and is no longer
  // consulted here.

  const freeVisit = presentation.freeNoticeServiceName !== null;
  const canOfferSettlement = Boolean(appointmentId && canRecordSettlement && !cardMoneyHeld && !prepareJustSucceeded && (!freeVisit || settledMethod));
  const draftReference = presentation.prepareFormAmount?.amountCents ?? settlementQuotedAmountCents;
  const [feeDraft, setFeeDraft] = useCheckoutFeeDraft(
    canOfferSettlement && isOwner && !settledMethod ? draftReference : null, initialFeeDraft,
  );
  // The recorded outstanding balance can be different from today's service
  // price. Keep the latter as Stripe's expected reference for its stale check.
  const outstanding = settledMethod === "still_owes" && settledAmountCents !== null && settledAmountCents > 0
    ? settledAmountCents : null;
  useEffect(() => { onDraftObserved?.(feeDraft); }); // after every render: observation only, the parent keeps it in a ref
  const confirmWaiver = Boolean(feeDraft && checkoutDraftAmount(feeDraft.finalFee) === 0);
  const needsSavedCard = !eligibility.eligible && eligibility.blockingReasons.includes(NO_CARD_ON_FILE_REASON);
  const stripeForm = presentation.prepareFormAmount !== null && eligibleDetails ? (
    <PrepareForm
      feeDraft={feeDraft}
      onFeeChange={setFeeDraft}
      confirmWaiver={confirmWaiver}
      outstandingCents={outstanding}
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
              try { await onSettlementRecorded(); } catch { /* The waiver was already saved. */ }
            }
            return;
          }
          const r = await prepareAction(fd);
          if (r.ok) {
            setPrepareJustSucceeded({ attemptId: r.attemptId });
            // PR #181. Force the persisted ready row to flow
            // into the page so the AttemptStatusPanel takes
            // over as the single source of truth. The local
            // banner is gated on !activeAttempt above so it
            // disappears as soon as the refresh completes.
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
      ? "Stripe needs an authorized saved card."
      : "Stripe is unavailable for this visit.";

  return (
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

      {/* PR #174. Active attempt status panel. Drives the full
          succeeded / pending / ready rendering from the persisted
          row so a refresh on the session detail page shows the
          same state the practitioner saw at submit. The patch on
          PR #174 narrowed this to activeAttempt (ACTIVE_STATUSES)
          so a failed / cancelled / blocked row does NOT take over
          the main slot; the callout below picks up that case. */}
      {visitBilled && billedMoney && <VisitMoneyBlock summary={billedMoney} currency={billedCurrency} stillToCollectCents={billedStillToCollectCents} entries={billedEntries} />}
      {/* A billed visit shows Collected / Refunded / Net above instead of ONE succeeded card payment's "Paid". A ready or pending attempt keeps its controls (Run charge, the status
          recheck): hiding them would strand a prepared payment that nothing else can run (Codex P2 on #1827). */}
      {!(visitBilled && billedMoney && activeAttempt?.status === "succeeded") && (<>
      {activeAttempt && (
        <AttemptStatusPanel
          attempt={activeAttempt}
          runChargeVisible={presentation.runChargeVisible && mayCollectPayment}
          sessionId={sessionId}
          clientId={clientId}
          isOwner={isOwner}
          executeAction={executeAction}
          sendReceiptAction={sendReceiptAction}
          refundAction={refundAction}
        />
      )}
      </>)}

      {/* PR #174 patch. Previous-terminal callout. When the latest
          historical attempt is failed / cancelled / blocked AND
          there is no active attempt, surface a compact panel above
          the Prepare form so the practitioner sees why they are
          being asked to prepare again. The full failure detail is
          rendered through the same per-status subcomponent the
          main slot would use; it is just demoted to a context
          panel here. */}
      {previousTerminalAttempt && (
        <PreviousTerminalCallout
          attempt={previousTerminalAttempt}
          isOwner={isOwner}
        />
      )}

      {/* PR #172 + PR #181 patch. Just-prepared in-session
          confirmation, scoped tightly to the brief render window
          between the action succeeding and router.refresh()
          re-fetching the persisted ready row. The banner is gated
          on !activeAttempt so it disappears the moment the
          persisted row catches up. Without the gate the banner
          stays visible through later succeeded / refunded states
          and conflicts with the per-status panels. */}
      {prepareJustSucceeded && !activeAttempt && (
        <div className="rounded-md border border-green-300 bg-green-50 p-3 text-xs text-green-900 dark:border-green-800 dark:bg-green-950/30 dark:text-green-200">
          <p className="font-medium">Session payment prepared.</p>
          <p className="mt-1">
            You can now run the charge.
          </p>
        </div>
      )}

      {appointmentId && canOfferSettlement && (
        <AppointmentSettlementControls
          feeDraft={feeDraft}
          onFeeChange={setFeeDraft}
          initialMethod={initialMethod ?? (isOwner && needsSavedCard ? "paid_e_transfer" : undefined)}
          currency={eligibility.jurisdiction?.currency ?? null}
          stripeForm={stripeForm}
          stripeUnavailable={stripeUnavailable}
          preparingCard={preparePending}
          appointmentId={appointmentId}
          isOwner={isOwner}
          settledMethod={settledMethod}
          settledId={settledId}
          settledAmountCents={settledAmountCents}
          settledQuotedCents={settledQuotedCents}
          defaultAmountCents={
            presentation.prepareFormAmount?.amountCents ??
            settlementQuotedAmountCents
          }
          onRecorded={onSettlementRecorded}
        />
      )}

      {/* HON-45. "No card on file" is a fact about the client, not a fault:
          completing and charting a visit takes no payment, and the visit stays
          outstanding. When it is the ONLY reason, say what is true, calmly.
          Any other reason, alone or alongside it, keeps the amber list,
          because those really are something to fix. */}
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

      {/* Blocked pricing: a calm explanation instead of a blank editable box.
          Preparation is withdrawn entirely. There is no amount to confirm. */}
      {/* A null result means the pricing context itself could not be loaded.
          Never render nothing: say so, and offer no prepare action. */}
      {presentation.unavailableExplanationVisible && (
        <p
          data-testid="pricing-blocked"
          className="rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200"
        >
          The payment amount could not be confirmed. Refresh and try again.
        </p>
      )}

      {/* FREE-01: an explicit $0 service renders a calm, factual state, never
          Prepare, never Run charge, and never the amber "pricing blocked"
          warning, because nothing is wrong. Defense in depth: even if a route
          reaches this card directly, there is no money-moving control here. */}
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

      {(!canOfferSettlement || settledMethod) && stripeForm}

      {eligibility.existingAttempts.length > 1 && (
        <AttemptHistory attempts={eligibility.existingAttempts} />
      )}


    </section>
    </VisitBilledContext.Provider>
  );
}

// ---------------------------------------------------------------------------
// PR #174 patch. Compact "previous attempt failed / cancelled /
// blocked" callout. Sits above the Prepare form when there is no
// active attempt but the most recent historical row is terminal-
// non-success. Renders the same FailedPanel / CancelledPanel /
// BlockedAttemptPanel detail so the practitioner sees the failure
// message, code, and timestamp; the difference vs the main-slot
// rendering is that the Prepare form continues to appear below
// (the panel here is context, not a duplicate-protection block).
// ---------------------------------------------------------------------------
function PreviousTerminalCallout({
  attempt,
  isOwner,
}: {
  attempt: SessionPaymentExistingAttemptSummary;
  isOwner: boolean;
}) {
  switch (attempt.status) {
    case "failed":
      return <FailedPanel attempt={attempt} isOwner={isOwner} />;
    case "cancelled":
      return <CancelledPanel attempt={attempt} />;
    case "blocked":
      return <BlockedAttemptPanel attempt={attempt} />;
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// PR #172. Blocking panel for the "not eligible + no active attempt"
// state. The eligibility helper already filtered the reasons; we
// render them as-is so the practitioner sees the same wording as the
// server-side blocking message.
// ---------------------------------------------------------------------------
function isNoCardOnly(reasons: string[]): boolean {
  return reasons.length === 1 && reasons[0] === NO_CARD_ON_FILE_REASON;
}

// HON-45. The cardless state, stated as a fact. Neutral, never amber, and
// never a promise of a charge: Hone can only charge a saved card, so clinical
// completion goes ahead and the visit simply stays OUTSTANDING.
//
// OUTSTANDING IS THE DEFAULT, NOT A RECORD. With no recorded settlement (or a
// recorded "still owes", which attests the same thing) the visit is unpaid, and
// that is shown without writing anything. It stops being outstanding only when
// a real settlement records money received or an owner waiver. Nothing here
// marks a visit paid or settled.
//
// Which amount (Codex P2 4365600234): a recorded "still owes" names its own
// debt, which the practitioner may have entered independently of the price,
// so it is shown as recorded. The quote is only for a visit with no
// settlement. An authoritatively free visit with no settlement owes nothing
// (Codex P2 4365600228), so no balance is claimed; a recorded "still owes"
// is a real record and is still shown.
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
    <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
      <p className="font-medium">
        Session payment cannot be prepared right now.
      </p>
      <ul className="mt-2 flex flex-col gap-1">
        {reasons.map((r, idx) => (
          <li key={idx}>{r}</li>
        ))}
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------------------
// PR #174. Status dispatcher. The persisted row drives the
// rendering; React local state is no longer the source of truth
// for the post-submit / post-execute UI.
// ---------------------------------------------------------------------------
function AttemptStatusPanel({
  attempt,
  sessionId,
  clientId,
  isOwner,
  executeAction,
  sendReceiptAction,
  refundAction,
  runChargeVisible,
}: {
  attempt: SessionPaymentExistingAttemptSummary;
  sessionId: string;
  clientId: string;
  isOwner: boolean;
  executeAction: ExecuteAction;
  sendReceiptAction: SendReceiptAction;
  refundAction: RefundAction;
  // Reviews 3780371682 / 3780573779. THE ready money-control decision, passed
  // through under its own name from decideSessionPaymentPresentation to
  // ReadyPanel's render gate. Only the `ready` branch consults it:
  // pending_stripe and succeeded are transaction state and are never affected
  // by current pricing.
  runChargeVisible: boolean;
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
        />
      );
    case "pending_stripe":
      return <PendingPanel attempt={attempt} isOwner={isOwner} />;
    case "succeeded":
      return (
        <SucceededPanel
          attempt={attempt}
          sessionId={sessionId}
          clientId={clientId}
          isOwner={isOwner}
          sendReceiptAction={sendReceiptAction}
          refundAction={refundAction}
        />
      );
    case "failed":
      return <FailedPanel attempt={attempt} isOwner={isOwner} />;
    case "cancelled":
      return <CancelledPanel attempt={attempt} />;
    case "blocked":
      return <BlockedAttemptPanel attempt={attempt} />;
    default:
      return <UnknownStatusPanel attempt={attempt} />;
  }
}

// ---------------------------------------------------------------------------
// PR #173 + #174. Ready panel. The Run charge button lives
// here and survives refresh. Two-click confirm prevents accidental
// double-tap charges.
// ---------------------------------------------------------------------------
function ReadyPanel({
  attempt,
  sessionId,
  clientId,
  isOwner,
  executeAction,
  runChargeVisible,
}: {
  attempt: SessionPaymentExistingAttemptSummary;
  sessionId: string;
  clientId: string;
  isOwner: boolean;
  executeAction: ExecuteAction;
  // Reviews 3780371682 / 3780573779. The prepared attempt is TRANSACTION
  // HISTORY and is always rendered. Only the money-moving section below is
  // withdrawn when current authoritative pricing is not `resolved`, otherwise
  // a single prepared payment appeared to vanish while still blocking
  // preparation. This is the SAME value the presentation decision exposes and
  // the tests assert, under the same name the whole way down.
  runChargeVisible: boolean;
}) {
  const [confirmExecute, setConfirmExecute] = useState(false);
  const [executePending, startExecuteTransition] = useTransition();
  const [executeError, setExecuteError] = useState<string | null>(null);
  const [executeBlockingReasons, setExecuteBlockingReasons] = useState<string[]>(
    [],
  );
  const [executeSuccess, setExecuteSuccess] = useState<{
    paymentIntentId: string;
    chargeId: string | null;
  } | null>(null);

  // After a successful execute the persisted row will be 'succeeded'
  // on next refresh. Until then we show an in-session success block
  // so the practitioner sees the PaymentIntent id immediately.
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
        <p className="text-xs text-amber-900 dark:text-amber-200">
          The client&apos;s saved card will be charged{" "}
          {formatMoney(attempt.amountCents, attempt.currency)}.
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
        {executeBlockingReasons.length > 0 && (
          <ul className="flex flex-col gap-1 text-xs text-amber-900 dark:text-amber-200">
            {executeBlockingReasons.map((r, idx) => (
              <li key={idx}>{r}</li>
            ))}
          </ul>
        )}
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={executePending || attempt.currency === null}
            onClick={() => {
              setExecuteError(null);
              setExecuteBlockingReasons([]);
              if (!confirmExecute) {
                setConfirmExecute(true);
                return;
              }
              const fd = new FormData();
              fd.set("attempt_id", attempt.id);
              fd.set("session_id", sessionId);
              fd.set("client_id", clientId);
              fd.set("confirm_charge", "true");
              // What is on screen, sent only so the server can REFUSE a charge
              // whose persisted currency differs. The server never takes the
              // currency from this field.
              fd.set("expected_currency", attempt.currency ?? "");
              startExecuteTransition(async () => {
                const r = await executeAction(fd);
                if (r.ok) {
                  setExecuteSuccess({
                    paymentIntentId: r.stripePaymentIntentId,
                    chargeId: r.stripeChargeId,
                  });
                  setConfirmExecute(false);
                  return;
                }
                setExecuteError(r.error);
                setExecuteBlockingReasons(r.blockingReasons ?? []);
                setConfirmExecute(false);
              });
            }}
            className="rounded-md bg-neutral-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-neutral-800 disabled:opacity-50 dark:bg-white dark:text-neutral-900"
          >
            {executePending
              ? "Running charge..."
              : confirmExecute
                ? `Confirm Stripe charge · ${formatMoney(attempt.amountCents, attempt.currency)}`
                : "Run charge"}
          </button>
          {confirmExecute && !executePending && (
            <button
              type="button"
              onClick={() => setConfirmExecute(false)}
              className="text-xs underline text-neutral-600 dark:text-neutral-400"
            >
              Cancel
            </button>
          )}
        </div>
      </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// PR #174. Pending panel. Reached when the claim RPC transitioned
// the row to pending_stripe but the create call did not return a
// terminal status (network blip, unknown error after claim, etc.).
// Mirrors ManualFeeChargeCard's PendingPanel: tells the operator
// the charge may need manual review, surfaces the PI id if
// the row has one, and explicitly avoids any Run-style button.
// ---------------------------------------------------------------------------
function PendingPanel({
  attempt,
  isOwner,
}: {
  attempt: SessionPaymentExistingAttemptSummary;
  isOwner: boolean;
}) {
  return (
    <div className="rounded-md border border-amber-300 bg-amber-50 p-3 dark:border-amber-800 dark:bg-amber-950/30">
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

// ---------------------------------------------------------------------------
// PR #174. Succeeded panel. Survives page refresh because every
// rendered field comes from the persisted row. Explicitly says
// "Charge succeeded" rather than "Payment complete" to keep
// the test-mode posture unambiguous.
// ---------------------------------------------------------------------------
function SucceededPanel({
  attempt,
  sessionId,
  clientId,
  isOwner,
  sendReceiptAction,
  refundAction,
}: {
  attempt: SessionPaymentExistingAttemptSummary;
  sessionId: string;
  clientId: string;
  isOwner: boolean;
  sendReceiptAction: SendReceiptAction;
  refundAction: RefundAction;
}) {
  // Compact card: derivePaymentSummary picks the SINGLE current headline,
  // "Paid" for a live charge, "Refunded" once the row carries
  // refund_status='succeeded', so the practitioner never sees a paid heading
  // and a refunded sub-panel fighting each other. Sub-panels handle the rest.
  const summary = derivePaymentSummary(attempt);
  const refunded = summary.kind === "refunded";
  return (
    <div
      className={
        // Keyed on the SUMMARY KIND (Insurance N1): only a paid charge is styled as paid. Refunded, pending and
        // unresolved states are never dressed in the emerald "paid" container.
        summary.kind === "paid" || summary.kind === "paid_receipt_failed"
          ? "rounded-md border border-emerald-200 bg-emerald-50/60 p-3 dark:border-emerald-900/50 dark:bg-emerald-950/20"
          : summary.kind === "refund_review" || summary.kind === "refund_action"
            ? "rounded-md border border-amber-300 bg-amber-50/60 p-3 dark:border-amber-800 dark:bg-amber-950/20"
            : "rounded-md border border-neutral-200 bg-white p-3 dark:border-neutral-800 dark:bg-neutral-950"
      }
    >
      {/* Compact practitioner face: "Paid · $X" (or "Refunded · $X"), with the
          charge date. Processor identifiers move into the owner-only disclosure
          below, never shown in the default charting view. */}
      <PaymentSummaryCard
        summary={summary}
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
        {/* PR #175 receipt sub-panel: receipt status + retry, email masked. */}
        <ReceiptSubPanel
          attempt={attempt}
          sessionId={sessionId}
          clientId={clientId}
          sendReceiptAction={sendReceiptAction}
        />

        {/* PR #178 refund sub-panel: owner-only Refund button; server refund
            authorization is unchanged (owner-only there too). */}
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

// ---------------------------------------------------------------------------
// PR #175. Receipt sub-panel for the succeeded state. Drives off
// the persisted receipt_status column (migration 0076) so the
// "already sent" + "failed" states survive page refresh. The
// "Send test receipt" button only renders when receipt_status is
// null or 'failed' (the latter so a terminal failure can still be
// retried after the operator investigates).
// ---------------------------------------------------------------------------
function ReceiptSubPanel({
  attempt,
  sessionId,
  clientId,
  sendReceiptAction,
}: {
  attempt: SessionPaymentExistingAttemptSummary;
  sessionId: string;
  clientId: string;
  sendReceiptAction: SendReceiptAction;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [localSent, setLocalSent] = useState<{ emailTo: string } | null>(null);

  // Persisted-state takes precedence; local in-session state is
  // for immediate feedback before the next render cycle catches
  // up via the page revalidatePath.
  const persistedSent = attempt.receiptStatus === "sent";
  const persistedFailed = attempt.receiptStatus === "failed";
  const persistedSending = attempt.receiptStatus === "sending";

  return (
    <div className="mt-3 flex flex-col gap-2 rounded-md border border-neutral-200 bg-white p-3 dark:border-neutral-700 dark:bg-neutral-950">
      <p className="text-[11px] font-medium uppercase tracking-wider text-neutral-600 dark:text-neutral-400">
        Receipt
      </p>

      {/* HON-140: open the receipt in Hone. Viewing sends nothing and changes
          nothing, so it is offered in every receipt state, including before a
          send and when the client has no email. Send receipt stays separate. */}
      {clientId && (
        <PendingLink
          href={receiptViewHref(clientId, attempt.id, sessionId)}
          data-testid="view-receipt"
          className="inline-flex min-h-[44px] items-center justify-center self-start rounded-md border border-neutral-300 bg-white px-4 py-2 text-xs font-medium text-neutral-900 hover:bg-neutral-50 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
        >
          View receipt
        </PendingLink>
      )}

      {/* Masked destination only: the full email never appears in the
          practitioner card (it stays in the owner-only technical details). */}
      {(persistedSent || localSent) && (
        <ReceiptStatus
          line={{
            kind: "sent",
            masked:
              maskReceiptEmail(localSent?.emailTo ?? attempt.receiptEmailTo) ||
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

      {persistedSending && !localSent && (
        <p className="text-xs text-neutral-600 dark:text-neutral-400">
          A receipt send is in flight. Refresh to see the latest state.
        </p>
      )}

      {error && (
        <p className="text-xs text-red-700 dark:text-red-400" role="alert">
          {error}
        </p>
      )}

      {!persistedSent &&
        !persistedSending &&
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
                  const r = await sendReceiptAction(fd);
                  // PR #175 patch. setLocalSent fires ONLY when
                  // r.ok === true. The sent_but_record_update
                  // _failed branch returns ok:false and a
                  // warning message; surfacing it as "already
                  // sent" via local state would let the
                  // practitioner walk away thinking the row is
                  // persisted when it is not.
                  if (r.ok) {
                    setLocalSent({ emailTo: r.emailTo });
                    return;
                  }
                  setError(r.error);
                });
              }}
              // min-h-[44px]: this is the control Chloe presses on a phone with a
        // client in the chair, so it meets the touch-target floor the rest of
        // the charting surfaces already use.
        className="inline-flex min-h-[44px] items-center justify-center self-start rounded-md bg-neutral-900 px-4 py-2 text-xs font-medium text-white hover:bg-neutral-800 disabled:opacity-50 dark:bg-white dark:text-neutral-900"
            >
              {pending ? "Sending receipt..." : "Send receipt"}
            </button>
          </>
        )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// PR #178. Refund sub-panel for the succeeded state. Drives off
// the persisted refund_status column (migration 0078) so the
// already-refunded + pending + failed-refund states survive a
// page refresh. The Refund charge button only renders when
// refund_status is null or 'failed' (the latter so a terminal
// failure can be retried after the operator investigates).
//
// Copy contract (pinned by source-grep tests):
//   * Header: "Refund"
//   * Idle state: "This creates a Stripe test-mode refund for
//     this charge. No live money is moved."
//   * Action button: "Refund charge"
//   * Confirm button: "Confirm: refund charge ($X.XX)"
//   * Succeeded state: "Test refund succeeded."
//   * Failed state: "Test refund failed."
//   * Pending state: "Refund pending."
// Forbidden copy:
//   "Live refund" / "Refund complete" / "Money returned" /
//   "Official refund receipt"
// ---------------------------------------------------------------------------
/** A visit with a split-payments bill refunds a card payment from the split panel (HON-123), so the older whole-payment refund control is withdrawn for it. */
const VisitBilledContext = createContext(false);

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

  // Persisted state takes precedence; local in-session state is
  // for the same-render-cycle flip before the page revalidatePath
  // catches up.
  // R1: ONE reading of our refund column AND the provider's (0240), so a refund the provider reports
  // failed/canceled is never shown as "succeeded", an unknown is never shown as "failed", and a New refund is
  // offered only when none can be in flight or done.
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

  // v1 refunds are full-only. The amount the practitioner is
  // confirming equals the charge amount; partial refunds may
  // land in a future PR without changing the schema (the CHECK
  // refund_amount_cents <= amount_cents already allows it).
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
          {/* ONE heading for every unresolved state (Sam, 12 Nov): the same words as the card header
              (REFUND_REVIEW_HEADING). The explanation under it differs by cause. */}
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
                // min-h-[44px]: this is the control Chloe presses on a phone with a
        // client in the chair, so it meets the touch-target floor the rest of
        // the charting surfaces already use.
        className="inline-flex min-h-[44px] items-center justify-center self-start rounded-md bg-neutral-900 px-4 py-2 text-xs font-medium text-white hover:bg-neutral-800 disabled:opacity-50 dark:bg-white dark:text-neutral-900"
              >
                Refund charge
              </button>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={pending || attempt.currency === null}
                  onClick={() => {
                    setError(null);
                    const fd = new FormData();
                    fd.set("attempt_id", attempt.id);
                    fd.set("session_id", sessionId);
                    fd.set("client_id", clientId);
                    fd.set("expected_currency", attempt.currency ?? "");
                    startTransition(async () => {
                      const r = await refundAction(fd);
                      // setLocalRefunded fires ONLY when r.ok ===
                      // true. The needs_manual_review branch
                      // returns ok:false so the practitioner sees
                      // the warning and does not assume the
                      // refund is complete.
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
                >
                  {pending
                    ? "Refunding charge..."
                    : `Confirm: refund charge (${refundAmountFormatted})`}
                </button>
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

// ---------------------------------------------------------------------------
// PR #174. Failed panel. Terminal in this PR (no retry affordance).
// The practitioner is told to prepare a new attempt instead of
// re-running the failed one, which mirrors the PR #173 helper's
// status-machine guarantee that 'failed' rows refuse retry.
// ---------------------------------------------------------------------------
function FailedPanel({
  attempt,
  isOwner,
}: {
  attempt: SessionPaymentExistingAttemptSummary;
  isOwner: boolean;
}) {
  return (
    <div className="rounded-md border border-red-200 bg-red-50/70 p-3 dark:border-red-900/50 dark:bg-red-950/20">
      <PaymentSummaryCard
        summary={derivePaymentSummary(attempt)}
        subLine={
          <>
            {/* practitioner-friendly reason; raw code/message stay owner-only */}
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
        <p className="text-xs text-neutral-600 dark:text-neutral-400">
          Prepare a new session payment attempt to try again.
        </p>
        <TechnicalPaymentDetails
          isOwner={isOwner}
          rows={technicalRowsForAttempt(attempt)}
        />
      </PaymentSummaryCard>
    </div>
  );
}

// ---------------------------------------------------------------------------
// PR #174. Cancelled panel. The session payment path does not yet
// surface a cancel affordance in this PR (the existing-attempt
// branch's two-click confirm is for execute only). A cancelled row
// arrives only via a future PR's cancel action; for now the panel
// is render-only.
// ---------------------------------------------------------------------------
function CancelledPanel({
  attempt,
}: {
  attempt: SessionPaymentExistingAttemptSummary;
}) {
  return (
    <div className="rounded-md border border-neutral-300 bg-neutral-50 p-3 text-xs text-neutral-700 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-300">
      <p className="font-medium">Session payment cancelled.</p>
      <p className="mt-1">
        Amount: {formatMoney(attempt.amountCents, attempt.currency)}
        {" · "}
        Prepared: <FormattedDateTime iso={attempt.createdAt} />
      </p>
      <p className="mt-1">
        Prepare a new session payment attempt if you need to charge this
        session.
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// PR #174. Blocked panel. The 'blocked' status enum value is
// reserved by the payment_charge_attempts CHECK constraint and is
// not written by any current code path. The panel exists so a row
// that arrives via a future flow renders cleanly.
// ---------------------------------------------------------------------------
function BlockedAttemptPanel({
  attempt,
}: {
  attempt: SessionPaymentExistingAttemptSummary;
}) {
  return (
    <div className="rounded-md border border-neutral-300 bg-neutral-50 p-3 text-xs text-neutral-700 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-300">
      <p className="font-medium">Session payment blocked.</p>
      <p className="mt-1">
        Amount: {formatMoney(attempt.amountCents, attempt.currency)}
        {" · "}
        Prepared: <FormattedDateTime iso={attempt.createdAt} />
      </p>
      <p className="mt-1">
        Prepare a new session payment attempt to try again.
      </p>
    </div>
  );
}

// Safety net for any status value the schema later adds but this
// component does not know about yet. Renders the bare metadata so
// the page does not silently drop the row.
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

// ---------------------------------------------------------------------------
// PR #172. Prepare form. Extracted to its own component to keep the
// status-dispatch logic readable. The form posts to
// prepareSessionPaymentChargeAction which writes one row to
// payment_charge_attempts and returns the new attempt id.
// ---------------------------------------------------------------------------
function PrepareForm({
  feeDraft,
  onFeeChange,
  confirmWaiver,
  outstandingCents,
  sessionId,
  eligibility,
  amount,
  isOwner,
  pending,
  error,
  noChargeRequired,
  blockingReasons,
  onSubmit,
}: {
  feeDraft?: CheckoutFeeDraft;
  onFeeChange: (draft: CheckoutFeeDraft) => void;
  confirmWaiver: boolean;
  outstandingCents: number | null;
  sessionId: string;
  eligibility: Extract<SessionPaymentEligibility, { eligible: true }>;
  // The SERVER's resolved REFERENCE price: what this booked service (or this
  // client's specific pricing) currently costs. It is the reminder and the
  // default, never the cage — see the block comment above the field below.
  amount: ResolvedSessionPaymentAmount;
  // Server-derived (practitioner.role). Used ONLY to tell a non-owner the
  // truth before she submits; the owner gate itself is enforced server-side in
  // decideCheckoutFinalAmount against the authenticated practitioner, and no
  // value from this component reaches that decision.
  isOwner: boolean;
  pending: boolean;
  error: string | null;
  // The calm $0.00 outcome. Distinct from `error`; see the card's state.
  noChargeRequired: string | null;
  blockingReasons: string[];
  onSubmit: (formData: FormData) => void;
}) {
  // F-PAY-002. The final charge is the practitioner's to author, so it is
  // CONTROLLED state here: the adjustment reason, the delta line and the
  // owner warning all have to react to it as she types.
  const [localAmount, setLocalAmount] = useState(
    centsToAmountInputValue(outstandingCents ?? amount.amountCents),
  );
  const [localReason, setLocalReason] = useState(
    outstandingCents !== null && outstandingCents !== amount.amountCents ? "Collect recorded outstanding balance" : "",
  );

  const finalAmount = feeDraft?.finalFee ?? localAmount;
  function setFinalAmount(value: string) {
    if (feeDraft) onFeeChange({...feeDraft, finalFee: value});
    else setLocalAmount(value);
  }

  // THE SAME parser the server uses, imported rather than re-written, so the
  // field cannot decide "this is a $100 adjustment" while the action decides
  // "this is malformed". A value that does not parse simply reveals nothing
  // extra; the server returns the precise reason on submit.
  const parsed = parseCadAmountToCents(
    finalAmount,
    SESSION_PAYMENT_AMOUNT_CEILING_CENTS,
  );
  const finalCents = parsed.ok ? parsed.cents : null;
  const isZero = finalCents === 0;
  // The DELTA line needs a real number on both sides, so it requires a parse.
  const isAdjusted =
    finalCents !== null && finalCents !== amount.amountCents && !isZero;

  // WHETHER TO ASK FOR A REASON. Three states count as "she has not changed
  // the total", and each of them is a distinct reason NOT to demand one:
  //
  //   untouched — the field still holds exactly the prefilled reference. This
  //     is NOT the same as "parses to the reference": a configured price above
  //     the ceiling prefills "5000.00", which the parser rejects, and treating
  //     that as an adjustment made the required reason block the submit so the
  //     practitioner never reached the server's "review the pricing" message.
  //   blank — an amount to fix, not an adjustment to justify.
  //   zero — its own outcome; nothing is prepared, so there is nothing to
  //     explain.
  //
  // Everything else asks, INCLUDING values that do not parse yet. Requiring a
  // parse here unmounted the field mid-keystroke — "100.50" passes through
  // "100." — and threw away the reason she had already typed.
  const untouched = finalAmount.trim() === centsToAmountInputValue(amount.amountCents);
  const blank = finalAmount.trim().length === 0;
  const differsFromReference =
    confirmWaiver || (!untouched && !blank && !isZero && finalCents !== amount.amountCents);

  return (
    <form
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
      {/* Gated on isZero as well as on the result: the panel states a fact about
          a $0.00 total, so it must not keep asserting that fact while she types
          a real one. */}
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

      {/* THE REFERENCE, as secondary context.
          F-PAY-001 made the server-resolved price the sole preparation amount,
          which closed a real hole (a tampered browser amount could become a
          chargeable row) and, in the same stroke, removed the till. Chloe:
          "I can't change to discount or add product etc. It needs to 'soft'
          show the price of the service so I am reminded what they booked but I
          also need to be able to change it."
          So this block is the REMINDER — what was booked and what it costs
          today — deliberately quieter than the field below it, and the
          editable Final charge is the total. It is still submitted back as
          expected_amount_cents, which can cause a stale-price rejection but can
          never choose a value. */}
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
        {/* The currency this form displays (the server-resolved jurisdiction).
            Submitted only so the server can REFUSE if it has since changed; the
            server prepares in its own jurisdiction currency, never this value. */}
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

      {/* THE TOTAL. Front and centre, never behind a disclosure, and big
          enough to hit with a client standing there. */}
      <label className="flex flex-col gap-1">
        <span className="text-[11px] uppercase tracking-wider text-neutral-500">
          Final charge ({currencyLabel(eligibility.jurisdiction.currency)})
        </span>
        <input
          type="text"
          name="final_amount_dollars"
          data-testid="final-charge-input"
          // Named for a person reading it aloud, not for its position on the
          // page, so a test and a screen reader find it the same way.
          aria-label={`Final charge in ${currencyName(eligibility.jurisdiction.currency)}`}
          value={finalAmount}
          onChange={(e) => setFinalAmount(e.target.value)}
          // `decimal`, not `numeric`: the iPad keyboard has to offer a decimal
          // point for $10.50 to be typeable at all.
          inputMode="decimal"
          autoComplete="off"
          // Room for the ceiling plus a currency symbol and separators; the
          // server parses strictly regardless of what fits here.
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

      {isZero && (
        <p
          data-testid="zero-charge-hint"
          role="status"
          aria-live="polite"
          className="rounded-md border border-neutral-300 bg-neutral-50 p-2 text-[11px] text-neutral-700 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-300"
        >
          {confirmWaiver ? "Confirm the fee waiver to close this visit’s balance." : "No charge is required at $0.00. Nothing will be prepared."}
        </p>
      )}

      {/* The reason is required exactly when the total differs, and only then.
          The ordinary "charge what was booked" checkout stays a two-tap. */}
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
              value={feeDraft?.reason ?? localReason}
              onChange={e => {
                if (feeDraft) onFeeChange({...feeDraft, reason: e.target.value});
                else setLocalReason(e.target.value);
              }}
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
          // Honest UI, not a gate. The gate is the server's, against the
          // authenticated practitioner; this only saves a non-owner from
          // filling in a reason for a submission that will be refused.
          <p
            data-testid="owner-only-amount-hint"
            // Announced: this appears mid-typing and tells her the submission
            // will be refused, which is not something to discover by tabbing.
            role="status"
            aria-live="polite"
            className="rounded-md border border-amber-300 bg-amber-50 p-2 text-[11px] text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200"
          >
            {OWNER_ONLY_AMOUNT_ERROR}
          </p>
        ))}

      <label className="flex flex-col gap-1">
        <span className="text-[11px] uppercase tracking-wider text-neutral-500">
          Internal note (optional)
        </span>
        {/* Optional (Chloe workflow fix): the note is no longer `required`, so a
            client-present quick checkout is few-tap. Blank input is stored as
            NULL server-side; a real note is preserved and still length-capped. */}
        <textarea
          name="internal_note"
          rows={3}
          maxLength={SESSION_PAYMENT_INTERNAL_NOTE_MAX_LENGTH}
          placeholder="Optional note explaining the session payment (visible only to studio members)."
          className="rounded-md border border-neutral-300 bg-white px-2 py-1.5 text-sm outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950"
        />
      </label>

      <div className="flex flex-col gap-1 rounded-md border border-neutral-200 bg-neutral-50 p-2 text-[11px] text-neutral-600 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-400">
        <p>
          Card on file: {eligibility.card.brand} ending in {eligibility.card.last4}.
        </p>
        <p>
          Card authorization v{eligibility.cardAuthorization.templateVersion}{" "}
          signed{" "}
          <FormattedDateTime iso={eligibility.cardAuthorization.signedAt} />.
        </p>
        <p>
          You will review and confirm this amount before your client’s card is charged.
        </p>
      </div>

      <button
        type="submit"
        disabled={pending}
        // min-h-[44px]: this is the control Chloe presses on a phone with a
        // client in the chair, so it meets the touch-target floor the rest of
        // the charting surfaces already use.
        className="inline-flex min-h-[44px] items-center justify-center self-start rounded-md bg-neutral-900 px-4 py-2 text-xs font-medium text-white hover:bg-neutral-800 disabled:opacity-50 dark:bg-white dark:text-neutral-900"
      >
        {pending ? (confirmWaiver ? "Recording..." : "Preparing...") : confirmWaiver ? "Confirm fee waiver" : "Checkout with Stripe"}
      </button>
    </form>
  );
}

// ---------------------------------------------------------------------------
// PR #174. Compact history panel for prior attempts on the same
// session. Only visible when there are 2+ attempts; the active
// attempt is already rendered in AttemptStatusPanel above. The
// older rows are read-only and rendered as quiet record rows.
// ---------------------------------------------------------------------------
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
