"use client";

import { SESSION_PAYMENT_AMOUNT_CEILING_CENTS } from "@/lib/billing/session-payment-types";
import { emitCheckoutComplete } from "@/lib/sounds/checkout";
import { CorrectSettledPayment } from "@/components/correct-payment-form";
import { useEffect, useId, useState, useTransition, type ReactNode } from "react";
import { CHOOSE_METHOD_FIRST, CheckoutMethodPicker, type CheckoutMethod } from "@/components/checkout-method-picker";
import {
  CheckoutFeeFields, WaiverFeeFields, checkoutDraftAmount, checkoutReceivedCents, isReceivedMethod,
  settlementFormData, useCheckoutFeeDraft, waivedVisitData, type CheckoutFeeDraft,
} from "@/components/checkout-fee-fields";
import { PressStatus } from "@/components/press-status";
import { usePressGuard } from "@/components/use-press-guard";
import { useRefreshOnClose } from "@/components/use-refresh-on-close";
import { useRouter } from "next/navigation";
import {
  recordAppointmentSettlementAction,
  supersedeAppointmentSettlementAction,
  waiveAppointmentFeeAction,
  finishVisitAndWaiveFeeAction,
  type SettlementActionResult,
} from "@/app/(app)/appointment-settlement-actions";
import {
  SETTLEMENT_ACTION_LABEL,
  SETTLEMENT_BADGE_LABEL,
  isExternallyCollected,
  type SettlementMethod,
} from "@/lib/billing/settlement-types";
import { formatMoney, type PaymentCurrency } from "@/lib/billing/payment-jurisdiction";
import { parseCadAmountToCents, formatCadFromCents } from "@/lib/billing/cad-amount";
import { balanceOwingText, NO_SECOND_PAYMENT_NOTE, PART_PAID_LABEL, partPaidText, PAYMENT_NOT_CONFIRMED_LABEL, settledPayment } from "@/lib/billing/part-paid";
import { formatRecordedTax, type RecordedTax } from "@/lib/billing/tax/recorded-sale-tax";
import { formatSaleTaxLine, saleTaxBreakdown, taxedTotalCents, type AppointmentSaleTax } from "@/lib/billing/tax/sale-tax-rate";

type Props = {
  initialMethod?: CheckoutMethod;
  initialFeeDraft?: CheckoutFeeDraft;
  startEmpty?: boolean;
  feeDraft?: CheckoutFeeDraft;
  onDraftObserved?: (draft: CheckoutFeeDraft | undefined) => void;
  onWaiverSelected?: (selected: boolean) => void;
  onFeeChange?: (draft: CheckoutFeeDraft) => void;
  stripeForm?: ReactNode;
  stripeUnavailable?: string;
  savedCard?: string | null;
  currency?: PaymentCurrency | null;
  preparingCard?: boolean;
  finishVisit?: boolean;
  appointmentId: string;
  isOwner: boolean;
  settledMethod?: SettlementMethod | null;
  settledId?: string | null;
  settledAmountCents?: number | null;
  settledQuotedCents?: number | null;
  settledSubtotalCents?: number | null;
  settledFeeTax?: RecordedTax | null;
  settledOtherCurrency?: boolean;
  defaultAmountCents?: number | null;
  saleTax?: AppointmentSaleTax | null;
  onRecorded?: () => void | Promise<void>;
  collectBalance?: ReactNode;
};

export function AppointmentSettlementControls({
  appointmentId,
  isOwner,
  initialMethod,
  initialFeeDraft,
  startEmpty = false,
  feeDraft,
  onDraftObserved,
  onWaiverSelected,
  onFeeChange,
  stripeForm,
  stripeUnavailable,
  savedCard = null,
  currency = null,
  preparingCard = false,
  finishVisit = false,
  settledMethod = null,
  settledId = null,
  settledAmountCents = null,
  settledQuotedCents = null,
  settledSubtotalCents = null,
  settledFeeTax = null,
  settledOtherCurrency = false,
  defaultAmountCents = null,
  saleTax = null,
  onRecorded,
  collectBalance = null,
}: Props) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [open, setOpen] = useState<SettlementMethod | null>(
    initialMethod && initialMethod !== "stripe" && (initialMethod !== "waived" || isOwner) ? initialMethod : null,
  );
  const [error, setError] = useState<string | null>(null);
  const [amount, setAmount] = useState<string>(
    !startEmpty && defaultAmountCents !== null && defaultAmountCents >= 0 && saleTax?.kind !== "refused"
      ? ((saleTax ? taxedTotalCents(defaultAmountCents, saleTax) : defaultAmountCents) / 100).toFixed(2)
      : "",
  );
  const [note, setNote] = useState("");
  const [waiverReason, setWaiverReason] = useState(initialMethod === "waived" && initialFeeDraft && checkoutDraftAmount(initialFeeDraft.finalFee) === 0 ? initialFeeDraft.reason : "");
  const [localDraft, setLocalDraft] = useCheckoutFeeDraft(isOwner ? defaultAmountCents : null, initialFeeDraft, startEmpty);
  const draft = feeDraft ?? localDraft;
  useEffect(() => { onDraftObserved?.(draft); });
  const changeDraft = onFeeChange ?? setLocalDraft;
  const finalCents = draft ? checkoutDraftAmount(draft.finalFee) : null;
  const zeroWaiver = Boolean(draft && finalCents === 0);
  const waiverSelected = !settledMethod && (open === "waived" || zeroWaiver);
  useEffect(() => { onWaiverSelected?.(waiverSelected); }, [onWaiverSelected, waiverSelected]);
  const taxRefusal = saleTax?.kind === "refused" ? saleTax.message : null;
  const receivedCents = draft ? checkoutReceivedCents(draft, saleTax) : parseAmountToCents(amount);
  const defaultTaxLine = !draft && defaultAmountCents !== null && defaultAmountCents > 0 && saleTax
    ? formatSaleTaxLine(saleTaxBreakdown(defaultAmountCents, saleTax))
    : null;
  const confirmLabel = open === null ? "Record payment"
    : open === "waived" || zeroWaiver ? (finishVisit ? "Finish & waive fee" : "Record waiver")
    : open === "still_owes" ? "Record amount owed"
    : receivedCents === null ? "Confirm payment" : `Confirm payment · ${formatMoney(receivedCents, currency)}`;
  const press = usePressGuard(confirmLabel, open === null || pending);
  const chooseId = useId();
  const refreshOnClose = useRefreshOnClose();
  const errorAlert = error && (
    <p
      role="alert"
      data-testid="settlement-error"
      className="mt-2 rounded-md border border-red-300 bg-red-50 p-2 text-xs text-red-900 dark:border-red-800 dark:bg-red-950/30 dark:text-red-200"
    >
      {error}
    </p>
  );
  const chooseFirst = open === null && !pending && !stripeForm && !finishVisit;

  if (settledMethod) {
    const payment = typeof settledAmountCents !== "number" ? null : settledPayment({
      method: settledMethod, amountCents: settledAmountCents, quotedAmountCents: settledQuotedCents,
      subtotalCents: settledSubtotalCents, feeTax: settledFeeTax, otherCurrency: settledOtherCurrency,
    });
    const part = payment?.kind === "part" ? payment.partPaid : null;
    const receivedAs = SETTLEMENT_BADGE_LABEL[settledMethod].replace(/^Paid · /, "");
    const taxText = part || payment?.kind === "nothing_paid" || settledMethod === "still_owes"
      ? formatRecordedTax(settledFeeTax, formatCadFromCents, part?.paidCents ?? 0)
      : null;
    return (
      <div
        data-testid="appointment-settlement-recorded"
        className="rounded-md border border-neutral-200 bg-neutral-50 p-3 text-xs text-neutral-700 dark:border-neutral-800 dark:bg-neutral-900/40 dark:text-neutral-300"
      >
        <span className="font-medium">
          {payment?.kind === "part" ? `${PART_PAID_LABEL} · ${receivedAs}`
            : payment?.kind === "not_confirmed" ? `${PAYMENT_NOT_CONFIRMED_LABEL} · ${receivedAs}`
            : payment?.kind === "nothing_paid" ? SETTLEMENT_BADGE_LABEL.still_owes
            : SETTLEMENT_BADGE_LABEL[settledMethod]}
        </span>
        {typeof settledAmountCents === "number" && payment?.kind === "settled" && (
          <> {"·"} {formatCadFromCents(settledAmountCents)}</>
        )}
        {part && <p data-testid="settled-part-paid" className="mt-1 font-medium tabular-nums">{partPaidText(part)}</p>}
        {payment?.kind === "nothing_paid" && <p className="mt-1 font-medium tabular-nums">{balanceOwingText(payment.totalCents)}</p>}
        {taxText && <p data-testid="settled-fee-tax" className="mt-1">{taxText}</p>}
        {(part || payment?.kind === "nothing_paid") && (collectBalance && isOwner
          ? <div className="mt-2">{collectBalance}</div>
          : <p data-testid="settled-no-second-payment" className="mt-1">{NO_SECOND_PAYMENT_NOTE}</p>)}
        <p className="mt-1 text-neutral-500 dark:text-neutral-400">
          Recorded by the studio, not verified by Hone.
          {isOwner
            ? " Only the studio owner can correct this, and the original record is kept."
            : " Ask the studio owner if this needs correcting."}
        </p>
        {isOwner && settledId && isExternallyCollected(settledMethod) && typeof settledAmountCents === "number" && settledAmountCents > 0 && !settledOtherCurrency && (
          <CorrectSettledPayment appointmentId={appointmentId} settledId={settledId} method={settledMethod} amountCents={settledAmountCents} currency={currency ?? "cad"}
            owedCents={typeof settledQuotedCents === "number" ? Math.max(0, settledQuotedCents + (settledFeeTax?.taxCents ?? 0) - settledAmountCents) : null}
            onCorrected={async () => { router.refresh(); await onRecorded?.(); }} />
        )}
        {isOwner && settledMethod === "still_owes" && settledId && (
          <ReceivedPaymentCorrection
            appointmentId={appointmentId}
            settledId={settledId}
            outstandingCents={startEmpty ? null : settledAmountCents}
            onRecorded={onRecorded}
          />
        )}
        {errorAlert}
      </div>
    );
  }

  const keepAnswer = async () => {
    refreshOnClose();
    try { await onRecorded?.(); } catch { }
  };

  const submit = (method: SettlementMethod) => {
    setError(null);
    if (method === "waived" || zeroWaiver) {
      if (!isOwner || !draft || draft.referenceCents <= 0) {
        setError("The original fee could not be confirmed. Reopen checkout before waiving it.");
        return;
      }
      const reason = method === "waived" ? waiverReason : draft.reason;
      if (!reason.trim()) {
        setError("Enter a reason for the fee waiver.");
        return;
      }
      const data = waivedVisitData(appointmentId, { ...draft, reason, finalFee: "0.00", received: null });
      startTransition(async () => {
        try {
          const result = finishVisit ? await finishVisitAndWaiveFeeAction(data) : await waiveAppointmentFeeAction(data);
          if (!result.ok) {
            setError("error" in result ? result.error : result.message);
            if ("completed" in result && result.completed) router.refresh();
            if ("code" in result && result.code === "already_settled") await keepAnswer();
            return;
          }
          setOpen(null);
          router.refresh();
          if (onRecorded) {
            try { await onRecorded(); } catch { }
          }
        } catch {
          setError("Could not verify the waiver. Refresh checkout before retrying.");
        }
      });
      return;
    }
    const built = settlementFormData({ appointmentId, method, draft, saleTax, receivedCents, note });
    if (!built.ok) {
      setError(built.error);
      return;
    }
    const fd = built.fd;
    startTransition(async () => {
      const r: SettlementActionResult = await recordAppointmentSettlementAction(fd);
      if (r.ok) {
        if (isReceivedMethod(method)) emitCheckoutComplete();
        setOpen(null);
        router.refresh();
        if (onRecorded) {
          try {
            await onRecorded();
          } catch {
          }
        }
        return;
      }
      setError(r.message);
      if (r.code === "already_settled") await keepAnswer();
    });
  };

  return (
    <div
      data-testid="appointment-settlement-controls"
      className="border-t border-neutral-200 pt-3 dark:border-neutral-800"
    >
      <CheckoutMethodPicker
        method={open ?? (stripeForm ? "stripe" : null)}
        onSelect={method => {
          press.changedByPerson();
          setError(null);
          if (method === "waived" && open !== "waived") setWaiverReason(zeroWaiver ? draft?.reason ?? "" : "");
          setOpen(method === "stripe" ? null : method);
        }}
        isOwner={isOwner}
        waiverOnly={finishVisit}
        showStripe={Boolean(stripeForm || stripeUnavailable)}
        stripeUnavailable={stripeUnavailable}
        savedCard={savedCard}
        disabled={pending || preparingCard}
      />
      {stripeForm && <div hidden={pending || open !== null} className="mt-3">{stripeForm}</div>}
      {!finishVisit && open !== "waived" && !zeroWaiver && (!stripeForm || open !== null) && (
        <p data-testid="settlement-received-rule" className="mt-2 text-xs text-neutral-600 dark:text-neutral-400">
          External payments are recorded by the studio. Hone does not collect or verify them.
          Record an external payment once the money arrives. An insurance claim stays outstanding until payment is received.
        </p>
      )}

      {!isOwner && (
        <p className="mt-2 text-xs text-neutral-500 dark:text-neutral-400">
          Waiving a fee is a studio-owner decision.
        </p>
      )}

      {(open || chooseFirst) && (
        <div className="mt-3 flex flex-col gap-2">
          {chooseFirst ? <p id={chooseId} className="text-sm">{CHOOSE_METHOD_FIRST}</p> : open === "waived" ? (
            draft ? <WaiverFeeFields referenceCents={draft.referenceCents} reason={waiverReason}
              onReasonChange={setWaiverReason} currency={currency} disabled={pending} />
              : <p role="status" className="text-sm">The original fee could not be confirmed. Reopen checkout before waiving it.</p>
          ) : draft ? (
            <CheckoutFeeFields draft={draft} onChange={next => { press.changedByPerson(); changeDraft(next); }} currency={currency}
              showReceived={isReceivedMethod(open)} showDue={!startEmpty} disabled={pending} saleTax={saleTax} />
          ) : <label className="text-xs text-neutral-700 dark:text-neutral-300">
            {open === "still_owes" ? "Amount still owed" : "Amount collected"}
            <input
              inputMode="decimal"
              value={amount}
              disabled={pending}
              data-testid="settlement-amount"
              onChange={(e) => { press.changedByPerson(); setAmount(e.target.value); }}
              className="mt-1 block w-40 rounded-md border border-neutral-300 px-2 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
            />
            {defaultTaxLine && (
              <span data-testid="checkout-tax-breakdown" className="mt-1 block">{defaultTaxLine}</span>
            )}
            {taxRefusal && (
              <span data-testid="checkout-tax-refused" role="status" className="mt-1 block text-amber-800 dark:text-amber-300">{taxRefusal}</span>
            )}
          </label>}
          {open && open !== "waived" && !zeroWaiver && <label className="text-xs text-neutral-700 dark:text-neutral-300">
            Note (optional, kept internal)
            <input
              value={note}
              maxLength={500}
              disabled={pending}
              data-testid="settlement-note"
              onChange={(e) => setNote(e.target.value)}
              className="mt-1 block w-full rounded-md border border-neutral-300 px-2 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
            />
          </label>}
          {zeroWaiver && open && open !== "waived" && <p className="text-xs text-neutral-600 dark:text-neutral-400">No payment will be taken.</p>}
          <div>
            <button
              type="button"
              disabled={pending || (taxRefusal !== null && open !== null && open !== "waived" && !zeroWaiver)}
              data-testid={`settlement-confirm-${open}`}
              aria-describedby={chooseFirst ? chooseId : undefined}
              {...press.buttonProps}
              onClick={() => { if (press.accepts() && open) submit(open); }}
              className="inline-flex min-h-[44px] items-center rounded-md bg-neutral-900 px-4 text-sm font-medium text-white disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50 dark:bg-neutral-100 dark:text-neutral-900"
            >
              {pending ? "Recording..." : confirmLabel}
            </button>
            <PressStatus press={press} />
          </div>
        </div>
      )}

      {errorAlert}
    </div>
  );
}

function parseAmountToCents(raw: string): number | null {
  const parsed = parseCadAmountToCents(raw, SESSION_PAYMENT_AMOUNT_CEILING_CENTS);
  return parsed.ok ? parsed.cents : null;
}

const RECEIVED_METHODS = ["paid_cash", "paid_e_transfer", "paid_other_external"] as const;

function ReceivedPaymentCorrection({
  appointmentId,
  settledId,
  outstandingCents,
  onRecorded,
}: {
  appointmentId: string;
  settledId: string;
  outstandingCents: number | null;
  onRecorded?: () => void | Promise<void>;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);
  const [method, setMethod] = useState<SettlementMethod | null>(null);
  const [amount, setAmount] = useState(
    typeof outstandingCents === "number" && outstandingCents >= 0
      ? (outstandingCents / 100).toFixed(2)
      : "",
  );
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  const submit = () => {
    setError(null);
    if (!method) {
      setError("Choose how the money was received.");
      return;
    }
    const cents = parseAmountToCents(amount);
    if (cents === null) {
      setError("Enter an amount like 45 or 45.00.");
      return;
    }
    if (!reason.trim()) {
      setError("Say why you are correcting this record.");
      return;
    }
    const fd = new FormData();
    fd.set("settlement_id", settledId);
    fd.set("appointment_id", appointmentId);
    fd.set("method", method);
    fd.set("amount_cents", String(cents));
    fd.set("reason", reason.trim());
    startTransition(async () => {
      const r = await supersedeAppointmentSettlementAction(fd);
      if (r.ok) {
        emitCheckoutComplete();
        setOpen(false);
        router.refresh();
        if (onRecorded) {
          try {
            await onRecorded();
          } catch {
          }
        }
        return;
      }
      setError(r.message);
    });
  };

  return (
    <div data-testid="settlement-received" className="mt-3 border-t border-neutral-200 pt-3 dark:border-neutral-800">
      {!open ? (
        <button
          type="button"
          data-testid="settlement-received-open"
          onClick={() => setOpen(true)}
          className="inline-flex min-h-[44px] items-center rounded-md border border-neutral-300 px-3 text-xs font-medium hover:bg-neutral-50 dark:border-neutral-700 dark:hover:bg-neutral-900"
        >
          Record payment received
        </button>
      ) : (
        <div className="flex flex-col gap-2">
          <p className="text-xs text-neutral-600 dark:text-neutral-400">
            Use this only once the money has actually been received. The
            &ldquo;Still owes&rdquo; record is kept in the history and a new
            record is added. This records what you say happened; Hone does not
            verify it.
          </p>
          <div className="flex flex-wrap gap-2">
            {RECEIVED_METHODS.map((m) => (
              <button
                key={m}
                type="button"
                disabled={pending}
                aria-pressed={method === m}
                data-testid={`settlement-received-method-${m}`}
                onClick={() => setMethod(m)}
                className={`inline-flex min-h-[44px] items-center rounded-md border px-3 text-xs font-medium disabled:opacity-50 ${
                  method === m
                    ? "border-neutral-800 bg-neutral-100 dark:border-neutral-300 dark:bg-neutral-800"
                    : "border-neutral-300 hover:bg-neutral-50 dark:border-neutral-700 dark:hover:bg-neutral-900"
                }`}
              >
                {SETTLEMENT_ACTION_LABEL[m]}
              </button>
            ))}
          </div>
          <label className="text-xs text-neutral-700 dark:text-neutral-300">
            Amount received
            <input
              inputMode="decimal"
              value={amount}
              disabled={pending}
              data-testid="settlement-received-amount"
              onChange={(e) => setAmount(e.target.value)}
              className="mt-1 block w-40 rounded-md border border-neutral-300 px-2 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
            />
          </label>
          <label className="text-xs text-neutral-700 dark:text-neutral-300">
            Reason for the correction (required, kept with the record)
            <input
              value={reason}
              maxLength={500}
              disabled={pending}
              data-testid="settlement-received-reason"
              onChange={(e) => setReason(e.target.value)}
              className="mt-1 block w-full rounded-md border border-neutral-300 px-2 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
            />
          </label>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={pending}
              data-testid="settlement-received-confirm"
              onClick={submit}
              className="inline-flex min-h-[44px] items-center rounded-md bg-neutral-900 px-4 text-sm font-medium text-white disabled:opacity-50 dark:bg-neutral-100 dark:text-neutral-900"
            >
              {pending ? "Recording..." : "Record payment received"}
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={() => setOpen(false)}
              className="inline-flex min-h-[44px] items-center rounded-md border border-neutral-300 px-3 text-xs dark:border-neutral-700"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      {error && (
        <p role="alert" data-testid="settlement-received-error" className="mt-2 rounded-md border border-red-300 bg-red-50 p-2 text-xs text-red-900 dark:border-red-800 dark:bg-red-950/30 dark:text-red-200">
          {error}
        </p>
      )}
    </div>
  );
}
