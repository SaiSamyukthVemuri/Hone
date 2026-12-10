"use client";

import { useEffect, useState, useTransition, type ReactNode } from "react";
import { CheckoutMethodPicker, type CheckoutMethod } from "@/components/checkout-method-picker";
import {
  CheckoutFeeFields, checkoutDraftAmount, isReceivedMethod, useCheckoutFeeDraft,
  writeFeeAdjustment, type CheckoutFeeDraft,
} from "@/components/checkout-fee-fields";
import { useRouter } from "next/navigation";
import {
  recordAppointmentSettlementAction,
  supersedeAppointmentSettlementAction,
  undoSettlementForCardAction,
  waiveAppointmentFeeAction,
  type SettlementActionResult,
} from "@/app/(app)/appointment-settlement-actions";
import {
  SETTLEMENT_ACTION_LABEL,
  SETTLEMENT_BADGE_LABEL,
  type SettlementMethod,
} from "@/lib/billing/settlement-types";
import { formatMoney, type PaymentCurrency } from "@/lib/billing/payment-jurisdiction";
import { formatCadFromCents } from "@/lib/billing/cad-amount";
import { settlementCoverage } from "@/lib/billing/settlement-coverage";

type Props = {
  initialMethod?: CheckoutMethod;
  initialFeeDraft?: CheckoutFeeDraft;
  feeDraft?: CheckoutFeeDraft;
  onDraftObserved?: (draft: CheckoutFeeDraft | undefined) => void;
  onFeeChange?: (draft: CheckoutFeeDraft) => void;
  stripeForm?: ReactNode;
  stripeUnavailable?: string;
  currency?: PaymentCurrency | null;
  preparingCard?: boolean;
  appointmentId: string;
  isOwner: boolean;
  settledMethod?: SettlementMethod | null;
  settledId?: string | null;
  settledAmountCents?: number | null;
  settledQuotedCents?: number | null;
  defaultAmountCents?: number | null;
  onRecorded?: () => void | Promise<void>;
};

export function AppointmentSettlementControls({
  appointmentId,
  isOwner,
  initialMethod,
  initialFeeDraft,
  feeDraft,
  onDraftObserved,
  onFeeChange,
  stripeForm,
  stripeUnavailable,
  currency = null,
  preparingCard = false,
  settledMethod = null,
  settledId = null,
  settledAmountCents = null,
  settledQuotedCents = null,
  defaultAmountCents = null,
  onRecorded,
}: Props) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [open, setOpen] = useState<SettlementMethod | null>(
    initialMethod && initialMethod !== "stripe" && (initialMethod !== "waived" || isOwner) ? initialMethod : null,
  );
  const [error, setError] = useState<string | null>(null);
  const [amount, setAmount] = useState<string>(
    defaultAmountCents !== null && defaultAmountCents >= 0
      ? (defaultAmountCents / 100).toFixed(2)
      : "",
  );
  const [note, setNote] = useState("");
  const [localDraft, setLocalDraft] = useCheckoutFeeDraft(isOwner ? defaultAmountCents : null, initialFeeDraft);
  const draft = feeDraft ?? localDraft;
  useEffect(() => { onDraftObserved?.(draft); });
  const changeDraft = onFeeChange ?? setLocalDraft;
  const finalCents = draft ? checkoutDraftAmount(draft.finalFee) : null;
  const zeroWaiver = Boolean(draft && finalCents === 0);
  const receivedCents = draft ? checkoutDraftAmount(draft.received ?? draft.finalFee) : parseAmountToCents(amount);

  if (settledMethod) {
    return (
      <div
        data-testid="appointment-settlement-recorded"
        className="rounded-md border border-neutral-200 bg-neutral-50 p-3 text-xs text-neutral-700 dark:border-neutral-800 dark:bg-neutral-900/40 dark:text-neutral-300"
      >
        <span className="font-medium">
          {SETTLEMENT_BADGE_LABEL[settledMethod]}
        </span>
        {typeof settledAmountCents === "number" && (
          <> {"·"} {formatCadFromCents(settledAmountCents)}</>
        )}
        {typeof settledAmountCents === "number" &&
          (() => {
            const cover = settlementCoverage(settledMethod, settledAmountCents, settledQuotedCents);
            return cover.kind === "part" ? (
              <p className="mt-1 font-medium">
                Part paid {"·"} {formatCadFromCents(cover.shortfallCents)} still owed of{" "}
                {formatCadFromCents(cover.quotedCents)}
              </p>
            ) : null;
          })()}
        <p className="mt-1 text-neutral-500 dark:text-neutral-400">
          Recorded by the studio, not verified by Hone.
          {isOwner
            ? " Only the studio owner can correct this, and the original record is kept."
            : " Ask the studio owner if this needs correcting."}
        </p>
        {isOwner && settledMethod === "still_owes" && settledId && (
          <ReceivedPaymentCorrection
            appointmentId={appointmentId}
            settledId={settledId}
            outstandingCents={settledAmountCents}
            onRecorded={onRecorded}
          />
        )}
        {isOwner && settledId && (
          <UndoForCard settledId={settledId} onRecorded={onRecorded} />
        )}
      </div>
    );
  }

  const submit = (method: SettlementMethod) => {
    setError(null);
    if (draft && (finalCents === null || (finalCents !== draft.referenceCents && !draft.reason.trim()))) {
      setError(finalCents === null ? "Enter a valid final fee." : "Enter a reason for the adjusted fee.");
      return;
    }
    const operation = zeroWaiver ? "waived" : method;
    if (operation === "waived" && !(draft?.reason.trim() && zeroWaiver) && !note.trim()) {
      setError("Enter a reason for the fee waiver.");
      return;
    }
    const cents = zeroWaiver ? draft!.referenceCents
      : draft && !isReceivedMethod(operation) ? finalCents : receivedCents;
    if (isReceivedMethod(operation) && (cents === 0 || (cents !== null && finalCents !== null && cents > finalCents))) {
      setError("Enter a positive amount received up to the final fee. Choose Still owes if nothing was received.");
      return;
    }
    if (cents === null) {
      setError("Enter an amount like 45 or 45.00.");
      return;
    }
    const fd = new FormData();
    fd.set("appointment_id", appointmentId);
    fd.set("amount_cents", String(cents));
    if (draft && finalCents !== null) writeFeeAdjustment(fd, draft, finalCents);
    if (note.trim()) fd.set("note", note.trim());
    startTransition(async () => {
      let r: SettlementActionResult;
      if (operation === "waived") {
        r = await waiveAppointmentFeeAction(fd);
      } else {
        fd.set("method", operation);
        r = await recordAppointmentSettlementAction(fd);
      }
      if (r.ok) {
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
    });
  };

  const enteredCents = receivedCents;
  const confirmPaymentLabel = enteredCents === null ? "Confirm payment" : `Confirm payment · ${formatMoney(enteredCents, currency)}`;

  return (
    <div
      data-testid="appointment-settlement-controls"
      className="border-t border-neutral-200 pt-3 dark:border-neutral-800"
    >
      <CheckoutMethodPicker
        method={open ?? (stripeForm ? "stripe" : null)}
        onSelect={method => {
          setError(null);
          setOpen(method === "stripe" ? null : method);
        }}
        isOwner={isOwner}
        showStripe={Boolean(stripeForm || stripeUnavailable)}
        stripeUnavailable={stripeUnavailable}
        disabled={pending || preparingCard}
      />
      {stripeForm && <div hidden={pending || open !== null} className="mt-3">{stripeForm}</div>}
      {(!stripeForm || open !== null) && (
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

      {open && (
        <div className="mt-3 flex flex-col gap-2">
          {draft ? (
            <CheckoutFeeFields draft={draft} onChange={changeDraft} currency={currency}
              showReceived={isReceivedMethod(open)} disabled={pending} />
          ) : <label className="text-xs text-neutral-700 dark:text-neutral-300">
            {open === "waived"
              ? "Amount waived"
              : open === "still_owes"
                ? "Amount still owed"
                : "Amount collected"}
            <input
              inputMode="decimal"
              value={amount}
              disabled={pending}
              data-testid="settlement-amount"
              onChange={(e) => setAmount(e.target.value)}
              className="mt-1 block w-40 rounded-md border border-neutral-300 px-2 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
            />
          </label>}
          <label className="text-xs text-neutral-700 dark:text-neutral-300">
            {open === "waived" && !zeroWaiver ? "Reason for fee waiver (kept internal)" : "Note (optional, kept internal)"}
            <input
              value={note}
              required={open === "waived" && !zeroWaiver}
              maxLength={500}
              disabled={pending}
              data-testid="settlement-note"
              onChange={(e) => setNote(e.target.value)}
              className="mt-1 block w-full rounded-md border border-neutral-300 px-2 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
            />
          </label>
          <div>
            <button
              type="button"
              disabled={pending}
              data-testid={`settlement-confirm-${open}`}
              onClick={() => submit(open)}
              className="inline-flex min-h-[44px] items-center rounded-md bg-neutral-900 px-4 text-sm font-medium text-white disabled:opacity-50 dark:bg-neutral-100 dark:text-neutral-900"
            >
              {pending ? "Recording..." : open === "waived" || zeroWaiver ? "Confirm fee waiver" : open === "still_owes" ? "Record amount owed" : confirmPaymentLabel}
            </button>
          </div>
        </div>
      )}

      {error && (
        <p
          role="alert"
          data-testid="settlement-error"
          className="mt-2 rounded-md border border-red-300 bg-red-50 p-2 text-xs text-red-900 dark:border-red-800 dark:bg-red-950/30 dark:text-red-200"
        >
          {error}
        </p>
      )}
    </div>
  );
}

function parseAmountToCents(raw: string): number | null {
  const text = raw.trim();
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(text)) return null;
  const cents = Math.round(Number.parseFloat(text) * 100);
  return Number.isSafeInteger(cents) && cents >= 0 && cents <= 200000
    ? cents
    : null;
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

function UndoForCard({
  settledId,
  onRecorded,
}: {
  settledId: string;
  onRecorded?: () => void | Promise<void>;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  const submit = () => {
    setError(null);
    if (!reason.trim()) {
      setError("Say why you are undoing this record.");
      return;
    }
    const fd = new FormData();
    fd.set("settlement_id", settledId);
    fd.set("reason", reason.trim());
    startTransition(async () => {
      const r = await undoSettlementForCardAction(fd);
      if (r.ok) {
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
    <div data-testid="settlement-undo" className="mt-3 border-t border-neutral-200 pt-3 dark:border-neutral-800">
      {!open ? (
        <button
          type="button"
          data-testid="settlement-undo-open"
          onClick={() => setOpen(true)}
          className="inline-flex min-h-[44px] items-center rounded-md border border-neutral-300 px-3 text-xs font-medium hover:bg-neutral-50 dark:border-neutral-700 dark:hover:bg-neutral-900"
        >
          Undo, charge card instead
        </button>
      ) : (
        <div className="flex flex-col gap-2">
          <p className="text-xs text-neutral-600 dark:text-neutral-400">
            Use this when this outcome was picked by mistake and the client is
            paying by card. The record is kept in the history, and checkout
            offers the card again. It cannot be undone once a card charge has
            succeeded or started.
          </p>
          <label className="text-xs text-neutral-700 dark:text-neutral-300">
            Reason for undoing (required, kept with the record)
            <input
              value={reason}
              maxLength={500}
              disabled={pending}
              data-testid="settlement-undo-reason"
              onChange={(e) => setReason(e.target.value)}
              className="mt-1 block w-full rounded-md border border-neutral-300 px-2 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
            />
          </label>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={pending}
              data-testid="settlement-undo-confirm"
              onClick={submit}
              className="inline-flex min-h-[44px] items-center rounded-md bg-neutral-900 px-4 text-sm font-medium text-white disabled:opacity-50 dark:bg-neutral-100 dark:text-neutral-900"
            >
              {pending ? "Undoing..." : "Undo and charge card"}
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
        <p role="alert" data-testid="settlement-undo-error" className="mt-2 rounded-md border border-red-300 bg-red-50 p-2 text-xs text-red-900 dark:border-red-800 dark:bg-red-950/30 dark:text-red-200">
          {error}
        </p>
      )}
    </div>
  );
}
