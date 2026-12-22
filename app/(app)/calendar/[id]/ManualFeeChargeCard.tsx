"use client";

import { describeFeeAmount } from "@/lib/billing/manual-fee-percent";
import { ONE_FEE_PER_APPOINTMENT_MESSAGE } from "@/lib/billing/manual-fee-one-per-appointment";
import { useId, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CheckoutAmount } from "@/components/checkout-amount";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { buttonClasses } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/feedback-state";
import { fieldControlClass } from "@/components/ui/field";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { SuccessCheck } from "@/components/ui/success-check";
import {
  MANUAL_FEE_INTERNAL_NOTE_MAX_LENGTH,
  type ManualFeeChargeType,
} from "@/lib/billing/manual-fee-types";
import type { FeeCardAttempt, FeeCardEligibility } from "@/lib/billing/manual-fee-card-view";
import { FEE_UNCLEAR_MESSAGE } from "@/lib/billing/manual-fee-attempt-state";
import {
  prepareManualFeeChargeAction,
  chargeManualFeeAttemptAction,
  cancelManualFeeChargeAttemptAction,
  sendFeeReceiptAction,
  refundFeeAttemptAction,
  closeDeclinedFeeAttemptAction,
} from "./manual-fee-actions";

type Props = {
  appointmentId: string;
  lateCancel: FeeCardEligibility;
  noShow: FeeCardEligibility;
};

function formatCents(cents: number, currency: string): string {
  const dollars = cents / 100;
  return `$${dollars.toFixed(2)} ${currency.toUpperCase()}`;
}

function chargeTypeLabel(t: ManualFeeChargeType): string {
  return t === "late_cancel" ? "Late cancellation fee" : "No-show fee";
}

const PANEL = "flex flex-col gap-3 rounded-lg p-4 text-sm";
const PANEL_TONE = {
  neutral: `${PANEL} bg-surface-sunken text-fg`,
  info: `${PANEL} bg-info-surface text-info-fg`,
  warning: `${PANEL} bg-warning-surface text-warning-fg`,
  danger: `${PANEL} bg-danger-surface text-danger-fg`,
};

function describeCard(card: { brand: string; last4: string }): string {
  const brand = card.brand.charAt(0).toUpperCase() + card.brand.slice(1);
  return `${brand} ending in ${card.last4}`;
}

export function ManualFeeChargeCard({
  appointmentId,
  lateCancel,
  noShow,
}: Props) {
  const [chargeType, setChargeType] =
    useState<ManualFeeChargeType>("late_cancel");
  const selected = chargeType === "late_cancel" ? lateCancel : noShow;
  const panelId = useId();

  const allAttempts = useMemo(() => {
    const seen = new Set<string>();
    const merged: FeeCardAttempt[] = [];
    for (const row of [
      ...lateCancel.attempts,
      ...noShow.attempts,
    ]) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      merged.push(row);
    }
    return merged;
  }, [lateCancel, noShow]);

  const { holding, terminal, otherTypeHolds } = useMemo(() => {
    const sameType = allAttempts.filter((r) => r.charge_type === chargeType);
    const otherType = allAttempts.filter((r) => r.charge_type !== chargeType);
    return {
      holding: sameType.find((r) => r.state.blocksNewCharge) ?? null,
      terminal: sameType[0] ?? null,
      otherTypeHolds: otherType.some((r) => r.state.blocksNewCharge),
    };
  }, [allAttempts, chargeType]);

  return (
    <section className="flex min-w-0 flex-col gap-4 rounded-xl border border-line bg-surface p-4 text-sm">
      <div className="flex flex-col gap-1">
        <h3 className="text-sm font-semibold">Cancellation/no-show fee</h3>
        <p className="text-xs text-fg-muted">
          Only charge a fee if the client agreed to the card authorization
          and the appointment policy shown here.
        </p>
        <p className="text-xs font-medium text-warning-fg">
          The client&apos;s saved card on file will be charged this fee.
        </p>
      </div>

      <SegmentedControl
        kind="tabs"
        label="Charge type"
        className="self-start"
        value={chargeType}
        onChange={setChargeType}
        items={(["late_cancel", "no_show"] as const).map((t) => ({ key: t, label: chargeTypeLabel(t), id: `${panelId}-${t}`, controls: panelId }))}
      />

      {allAttempts.length > 0 && (
        <div
          data-testid="fee-charge-history"
          className="flex flex-col gap-1.5 text-xs"
        >
          <span className="font-medium text-fg-muted">
            Charge history
          </span>
          <ul className="flex flex-col divide-y divide-line">
            {allAttempts.map((row) => {
              const state = row.state;
              const refund = row.refund.line;
              return (
                <li
                  key={row.id}
                  data-testid="fee-history-row"
                  className="flex flex-wrap items-center gap-x-2 gap-y-1 py-1.5 text-fg-muted"
                >
                  <span className="font-medium text-fg">
                    {chargeTypeLabel(row.charge_type)}
                  </span>
                  <span>·</span>
                  <span className="tabular-nums">{formatCents(row.amount_cents, row.currency)}</span>
                  <span>·</span>
                  <span data-testid="fee-history-status">{state.label}</span>
                  <span>·</span>
                  <FormattedDateTime iso={row.created_at} />
                  {refund && (
                    <>
                      <span>·</span>
                      <span data-testid="fee-history-refund">{refund}</span>
                      {row.refunded_at && row.refund.kind === "refunded" && (
                        <FormattedDateTime iso={row.refunded_at} />
                      )}
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <div id={panelId} role="tabpanel" aria-labelledby={`${panelId}-${chargeType}`} className="flex flex-col gap-4">
      {holding ? (
        <AttemptStatusPanel
          attempt={holding}
          appointmentId={appointmentId}
          card={selected.card}
        />
      ) : (
        <>
          {terminal && (
            <AttemptStatusPanel
              attempt={terminal}
              appointmentId={appointmentId}
              card={selected.card}
            />
          )}
          {otherTypeHolds ? (
            <BlockedPanel reasons={[ONE_FEE_PER_APPOINTMENT_MESSAGE]} />
          ) : !selected.eligible ? (
            <BlockedPanel reasons={selected.blockingReasons} />
          ) : (
            <PreparePanel
              appointmentId={appointmentId}
              chargeType={chargeType}
              eligibility={selected}
            />
          )}
        </>
      )}
      </div>
    </section>
  );
}

function BlockedPanel({ reasons }: { reasons: string[] }) {
  return (
    <div className={PANEL_TONE.warning}>
      <span className="font-medium">Cannot prepare fee charge:</span>
      <ul className="ml-5 list-disc">
        {reasons.map((reason) => (
          <li key={reason}>{reason}</li>
        ))}
      </ul>
    </div>
  );
}

function PreparePanel({
  appointmentId,
  chargeType,
  eligibility,
}: {
  appointmentId: string;
  chargeType: ManualFeeChargeType;
  eligibility: FeeCardEligibility;
}) {
  const [note, setNote] = useState("");
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [blockingReasons, setBlockingReasons] = useState<string[] | null>(
    null,
  );

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBlockingReasons(null);
    const fd = new FormData();
    fd.set("appointment_id", appointmentId);
    fd.set("charge_type", chargeType);
    fd.set("internal_note", note);
    fd.set("expected_currency", (eligibility.currency ?? "").toLowerCase());
    startTransition(async () => {
      const r = await prepareManualFeeChargeAction(fd);
      if (!r.ok) {
        setError(r.error);
        if (r.blockingReasons && r.blockingReasons.length > 0) {
          setBlockingReasons(r.blockingReasons);
        }
        return;
      }
    });
  }

  return (
    <form id="fee-prepare" onSubmit={submit} className="flex flex-col gap-4">
      <CheckoutAmount
        data-testid="fee-amount"
        label={chargeTypeLabel(chargeType)}
        value={eligibility.amountCents == null || !eligibility.currency ? null : formatCents(eligibility.amountCents, eligibility.currency)}
      />
      <dl className="flex flex-col gap-2 border-t border-line pt-3">
        {eligibility.feeBasis?.calcMode === "percent" && <PreviewRow label="How it is worked out">
          <span data-testid="fee-amount-basis">
            {describeFeeAmount({
              calcMode: eligibility.feeBasis?.calcMode,
              basisCents: eligibility.feeBasis?.basisCents,
              percentBp: eligibility.feeBasis?.percentBp,
              amountCents: eligibility.amountCents ?? 0,
              currency: eligibility.currency ?? "",
            })}
          </span>
        </PreviewRow>}
        <PreviewRow label="Client">{eligibility.clientName}</PreviewRow>
        <PreviewRow label="Appointment">
          {eligibility.serviceName ?? "Appointment"}
          {eligibility.startsAt && (
            <>
              {" "}·{" "}
              <FormattedDateTime iso={eligibility.startsAt} />
            </>
          )}
        </PreviewRow>
        <PreviewRow label="Card">
          {eligibility.card ? describeCard(eligibility.card) : "No saved card"}
        </PreviewRow>
        <PreviewRow label="Card authorization signed">
          {eligibility.cardAuthorizationSignedAt && (
            <FormattedDateTime iso={eligibility.cardAuthorizationSignedAt} />
          )}
        </PreviewRow>
        <PreviewRow label="Policy acknowledged">
          {eligibility.policyAcknowledgedAt && (
            <FormattedDateTime iso={eligibility.policyAcknowledgedAt} />
          )}
        </PreviewRow>
      </dl>

      {eligibility.feeBasis?.calcMode === "percent" ? (
        <p data-testid="fee-saved-amount-copy" className="text-xs font-medium">
          {describeFeeAmount({
            calcMode: "percent",
            basisCents: eligibility.feeBasis.basisCents,
            percentBp: eligibility.feeBasis.percentBp,
            amountCents: eligibility.amountCents ?? 0,
            currency: eligibility.currency ?? "",
          })}{" "}
          will be charged to the client&apos;s saved card. The amount is calculated from the booked service&apos;s price (or the client&apos;s custom price), before any tax. It is fixed when you prepare the charge and cannot be changed here.
        </p>
      ) : (
        <p data-testid="fee-saved-amount-copy" className="text-xs font-medium">
          The saved fixed {chargeTypeLabel(chargeType).toLowerCase()} of{" "}
          {formatCents(eligibility.amountCents ?? 0, eligibility.currency ?? "")} will be charged to the client&apos;s saved card. This is the amount set in your payment settings; it cannot be changed here.
        </p>
      )}
      <p className="rounded-lg bg-warning-surface p-3 text-xs text-warning-fg">
        {eligibility.timingClassification === "system_derived"
          ? "The rate is selected from the recorded cancellation time and the studio’s local date. Confirm this appointment qualifies under the acknowledged policy before preparing the charge."
          : "Timing classification is manual for this version. Confirm this appointment qualifies under the policy before preparing the charge."}
      </p>

      <label className="flex flex-col gap-1.5 text-xs">
        <span className="font-medium text-fg-muted">
          Internal note (required)
        </span>
        <textarea
          rows={3}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          maxLength={MANUAL_FEE_INTERNAL_NOTE_MAX_LENGTH}
          required
          placeholder="What policy clause supports this charge?"
          className={fieldControlClass({ className: "resize-none" })}
        />
        <span className="text-fg-muted">
          {note.length}/{MANUAL_FEE_INTERNAL_NOTE_MAX_LENGTH}
        </span>
      </label>

      <div className="flex flex-col gap-3">
        <button
          type="submit"
          disabled={pending || note.trim().length === 0}
          className={buttonClasses({ variant: "primary", className: "self-start py-2" })}
        >
          {pending ? "Preparing…" : "Prepare manual fee charge"}
        </button>
        <p className="text-xs text-fg-muted">
          This records intent only. No money is charged in this step.
        </p>
      </div>

      {error && (
        <div role="alert" className="flex flex-col gap-2 rounded-lg bg-danger-surface p-3 text-sm text-danger-fg">
          <span>{error}</span>
          {blockingReasons && blockingReasons.length > 0 && (
            <ul className="ml-5 list-disc">
              {blockingReasons.map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </form>
  );
}

function AttemptStatusPanel({
  attempt,
  appointmentId,
  card,
}: {
  attempt: FeeCardAttempt;
  appointmentId: string;
  card: FeeCardEligibility["card"];
}) {
  const state = attempt.state;
  switch (state.kind) {
    case "ready":
      return (
        <ReadyPanel
          attempt={attempt}
          appointmentId={appointmentId}
          card={card}
        />
      );
    case "pending":
      return <PendingPanel attempt={attempt} appointmentId={appointmentId} />;
    case "succeeded":
      return <SucceededPanel attempt={attempt} />;
    case "failed":
      return <FailedPanel attempt={attempt} />;
    case "needs_action":
      return <NeedsActionPanel />;
    case "cancelled":
      return <CancelledPanel attempt={attempt} />;
    case "expired":
      return <ExpiredPanel attempt={attempt} />;
    default:
      return <UnclearPanel attempt={attempt} />;
  }
}

function ReadyPanel({
  attempt,
  appointmentId,
  card,
}: {
  attempt: FeeCardAttempt;
  appointmentId: string;
  card: FeeCardEligibility["card"];
}) {
  const [chargePending, startCharge] = useTransition();
  const [cancelPending, startCancel] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState("");

  function runCharge() {
    setError(null);
    const fd = new FormData();
    fd.set("attempt_id", attempt.id);
    fd.set("confirm_charge", "true");
    fd.set("expected_currency", String(attempt.currency ?? "").toLowerCase());
    startCharge(async () => {
      const r = await chargeManualFeeAttemptAction(fd);
      if (!r.ok) {
        setError(r.error);
        return;
      }
    });
  }

  function cancelPrepared(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const fd = new FormData();
    fd.set("attempt_id", attempt.id);
    fd.set("cancelled_reason", cancelReason);
    startCancel(async () => {
      const r = await cancelManualFeeChargeAttemptAction(fd);
      if (!r.ok) {
        setError(r.error);
        return;
      }
    });
  }

  return (
    <div data-testid="fee-ready-panel" className={PANEL_TONE.neutral}>
      <h4 className="font-medium">Ready to charge</h4>
      <CheckoutAmount
        data-testid="fee-amount"
        label={chargeTypeLabel(attempt.charge_type)}
        value={formatCents(attempt.amount_cents, attempt.currency)}
        note={card ? describeCard(card) : undefined}
      />
      {attempt.calc?.mode === "percent" && <p className="text-xs">
        How it is worked out:{" "}
        <span data-testid="fee-amount-basis">
          {describeFeeAmount({ calcMode: attempt.calc?.mode, basisCents: attempt.calc?.basisCents, percentBp: attempt.calc?.percentBp, amountCents: attempt.amount_cents, currency: attempt.currency })}
        </span>
      </p>}
      <ul className="ml-5 list-disc text-xs">
        <li>card authorization signed</li>
        <li>policy acknowledged</li>
        <li>internal note recorded</li>
      </ul>
      {attempt.calc?.mode === "percent" ? (
        <p data-testid="fee-saved-amount-copy" className="text-xs font-medium">
          {describeFeeAmount({ calcMode: "percent", basisCents: attempt.calc.basisCents, percentBp: attempt.calc.percentBp, amountCents: attempt.amount_cents, currency: attempt.currency })}{" "}
          will be charged to the client&apos;s saved card. The amount was calculated when this charge was prepared, before any tax, and cannot be changed here. If the fee settings or the price have changed and you want the new figure, cancel this prepared charge and prepare it again.
        </p>
      ) : (
        <p data-testid="fee-saved-amount-copy" className="text-xs font-medium">
          The saved fixed {chargeTypeLabel(attempt.charge_type).toLowerCase()} of{" "}
          {formatCents(attempt.amount_cents, attempt.currency)} will be charged to the client&apos;s saved card. This is the amount set in your payment settings; it cannot be changed here.
        </p>
      )}
      <p className="rounded-lg bg-warning-surface p-3 text-xs text-warning-fg">
        The client&apos;s saved card on file will be charged this fee.
      </p>

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={runCharge}
          disabled={chargePending || cancelPending}
          className={buttonClasses({ variant: "primary", className: "py-2" })}
        >
          {chargePending
            ? "Running…"
            : `Charge ${chargeTypeLabel(attempt.charge_type).toLowerCase()} (${formatCents(attempt.amount_cents, attempt.currency)})`}
        </button>
        <button
          type="button"
          onClick={() => setCancelOpen((v) => !v)}
          disabled={chargePending || cancelPending}
          className={buttonClasses({ className: "py-2" })}
        >
          Cancel prepared fee
        </button>
      </div>

      {cancelOpen && (
        <form
          onSubmit={cancelPrepared}
          className="flex flex-col gap-3 border-t border-line pt-3"
        >
          <label className="flex flex-col gap-1.5 text-xs">
            <span className="font-medium text-fg-muted">
              Reason (required)
            </span>
            <textarea
              rows={2}
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              maxLength={500}
              required
              placeholder="Why are you cancelling this prepared fee?"
              className={fieldControlClass({ className: "resize-none" })}
            />
            <span className="text-fg-muted">{cancelReason.length}/500</span>
          </label>
          <div className="flex items-center gap-3">
            <button
              type="submit"
              disabled={cancelPending || cancelReason.trim().length === 0}
              className={buttonClasses({ variant: "primary", size: "sm" })}
            >
              {cancelPending ? "Cancelling…" : "Cancel prepared fee"}
            </button>
            <button
              type="button"
              onClick={() => setCancelOpen(false)}
              disabled={cancelPending}
              className={buttonClasses({ variant: "quiet", size: "sm" })}
            >
              Keep prepared
            </button>
          </div>
        </form>
      )}

      <span className="sr-only">{appointmentId}</span>

      {error && (
        <ErrorState title={error} />
      )}
    </div>
  );
}

function UnclearPanel({ attempt }: { attempt: FeeCardAttempt }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  function closeDeclined() {
    setError(null);
    const fd = new FormData();
    fd.set("attempt_id", attempt.id);
    startTransition(async () => {
      const r = await closeDeclinedFeeAttemptAction(fd);
      if (!r.ok) setError(r.error);
      else router.refresh();
    });
  }
  return (
    <div
      role="status"
      data-testid="fee-unclear-panel"
      className={PANEL_TONE.warning}
    >
      <h4 className="font-medium">{FEE_UNCLEAR_MESSAGE}</h4>
      <p className="text-xs">
        Hone cannot tell whether the card was charged. No new charge is offered while this is open.
      </p>
      {attempt.state.mayCloseDeclined && (
        <>
          <p className="text-xs">
            If the client&apos;s bank declined this charge, you can close this attempt. Hone asks the payment
            provider to cancel this same payment and only then lets you prepare a new fee. Nothing is charged.
          </p>
          <button
            type="button"
            data-testid="fee-close-declined"
            onClick={closeDeclined}
            disabled={pending}
            className={buttonClasses({ size: "sm", className: "self-start" })}
          >
            {pending ? "Closing…" : "Close declined attempt"}
          </button>
        </>
      )}
      {error && (
        <ErrorState title={error} />
      )}
    </div>
  );
}

function NeedsActionPanel() {
  return (
    <div
      role="status"
      data-testid="fee-needs-action-panel"
      className={PANEL_TONE.warning}
    >
      <h4 className="font-medium">Cancelled: nothing was taken.</h4>
      <p className="text-xs">
        The client&apos;s bank asked them to confirm this charge, so the attempt was cancelled with the payment provider. It can no longer be completed and nothing was taken. You can prepare a new fee.
      </p>
    </div>
  );
}

function PendingPanel({
  attempt,
  appointmentId,
}: {
  attempt: FeeCardAttempt;
  appointmentId: string;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function refreshCharge() {
    setError(null);
    const fd = new FormData();
    fd.set("attempt_id", attempt.id);
    fd.set("confirm_charge", "true");
    fd.set("expected_currency", String(attempt.currency ?? "").toLowerCase());
    startTransition(async () => {
      const r = await chargeManualFeeAttemptAction(fd);
      if (!r.ok) {
        setError(r.error);
      }
    });
  }

  return (
    <div className={PANEL_TONE.warning}>
      <h4 className="font-medium">Charge pending.</h4>
      <p className="text-xs">
        The previous payment attempt is still being checked. Use Refresh status
        to check it again. Hone will not create another payment attempt.
      </p>
      <button
        type="button"
        onClick={refreshCharge}
        disabled={pending}
        className={buttonClasses({ size: "sm", className: "self-start" })}
      >
        {pending ? "Refreshing…" : "Refresh status"}
      </button>
      <span className="sr-only">{appointmentId}</span>
      {error && (
        <ErrorState title={error} />
      )}
    </div>
  );
}

function SucceededPanel({
  attempt,
}: {
  attempt: FeeCardAttempt;
}) {
  return (
    <div data-testid="fee-succeeded-panel" className={PANEL_TONE.neutral}>
      <h4 className="flex items-center gap-2 font-medium">
        {attempt.refund.kind === "refunded" ? null : <SuccessCheck still className="text-success-fg" />}
        Charge succeeded.
      </h4>
      <CheckoutAmount
        data-testid="fee-amount"
        label={chargeTypeLabel(attempt.charge_type)}
        value={formatCents(attempt.amount_cents, attempt.currency)}
        note={attempt.charged_at ? <FormattedDateTime iso={attempt.charged_at} /> : undefined}
      />
      <FeeReceiptRefundControls attempt={attempt} />
    </div>
  );
}

function FeeReceiptRefundControls({
  attempt,
}: {
  attempt: FeeCardAttempt;
}) {
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const router = useRouter();
  function run(action: (fd: FormData) => Promise<{ ok: boolean } & { error?: string }>) {
    startTransition(async () => {
      const fd = new FormData();
      fd.set("attempt_id", attempt.id);
      fd.set("expected_currency", String(attempt.currency ?? "").toLowerCase());
      const apptId = window.location.pathname.split("/").pop() ?? "";
      fd.set("appointment_id", apptId);
      const r = await action(fd);
      setMessage(r.ok ? "Done." : (r.error ?? "Something went wrong."));
      router.refresh();
    });
  }
  const refund = attempt.refund;
  const receiptSent = attempt.receipt_sent;
  return (
    <div className="flex flex-wrap items-center gap-2 pt-1">
      {receiptSent ? (
        <span className="text-xs">Receipt sent.</span>
      ) : (
        <button
          type="button"
          disabled={pending}
          onClick={() => run(sendFeeReceiptAction)}
          className={buttonClasses({ size: "sm" })}
        >
          Send receipt
        </button>
      )}
      {refund.kind === "refunded" ? (
        <span data-testid="fee-refund-line" className="text-xs font-medium">{refund.line}</span>
      ) : refund.mayStartRefund ? (
        <>
          {refund.line && (
            <span data-testid="fee-refund-line" className="text-xs">{refund.line}</span>
          )}
          <button
            type="button"
            disabled={pending}
            onClick={() => run(refundFeeAttemptAction)}
            className={buttonClasses({ size: "sm" })}
          >
            Refund charge
          </button>
        </>
      ) : (
        refund.line && (
          <span data-testid="fee-refund-line" className="text-xs font-medium">{refund.line}</span>
        )
      )}
      {message && <span className="text-xs">{message}</span>}
    </div>
  );
}

function FailedPanel({
  attempt,
}: {
  attempt: FeeCardAttempt;
}) {
  return (
    <div data-testid="fee-failed-panel" className={PANEL_TONE.danger}>
      <h4 className="font-medium">Charge failed.</h4>
      {attempt.failure_message && (
        <p className="text-xs">Reason: {attempt.failure_message}</p>
      )}
      {attempt.failure_code && (
        <p className="text-xs font-mono">Code: {attempt.failure_code}</p>
      )}
      {attempt.failed_at && (
        <p className="text-xs">
          <FormattedDateTime iso={attempt.failed_at} />
        </p>
      )}
    </div>
  );
}

function ExpiredPanel({ attempt }: { attempt: FeeCardAttempt }) {
  return (
    <div data-testid="fee-expired-panel" className={PANEL_TONE.neutral}>
      <h4 className="font-medium">Expired</h4>
      <p className="text-xs">
        This fee was prepared <FormattedDateTime iso={attempt.created_at} /> and never charged, so it expired after 24 hours. Nothing was taken.
      </p>
      <a href="#fee-prepare" className={buttonClasses({ size: "sm", className: "self-start" })}>
        Prepare a new charge
      </a>
    </div>
  );
}

function CancelledPanel({
  attempt,
}: {
  attempt: FeeCardAttempt;
}) {
  return (
    <div className={PANEL_TONE.neutral}>
      <h4 className="font-medium">
        Prepared fee was cancelled before charging.
      </h4>
      {attempt.cancelled_reason && (
        <p className="text-xs">Reason: {attempt.cancelled_reason}</p>
      )}
      {attempt.cancelled_at && (
        <p className="text-xs">
          <FormattedDateTime iso={attempt.cancelled_at} />
        </p>
      )}
    </div>
  );
}

function PreviewRow({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
      <dt className="text-xs font-medium text-fg-muted">
        {label}
      </dt>
      <dd className="text-sm">{children}</dd>
    </div>
  );
}
