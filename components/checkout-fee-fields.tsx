"use client";

import { useState } from "react";
import { CheckoutAmount } from "@/components/checkout-amount";
import type { CheckoutMethod } from "@/components/checkout-method-picker";
import { centsToAmountInputValue, parseCadAmountToCents } from "@/lib/billing/cad-amount";
import { currencyLabel, formatMoney, type PaymentCurrency } from "@/lib/billing/payment-jurisdiction";
import { SESSION_PAYMENT_ADJUSTMENT_REASON_MAX_LENGTH, SESSION_PAYMENT_AMOUNT_CEILING_CENTS } from "@/lib/billing/session-payment-types";
import { formatSaleTaxLine, saleTaxBreakdown, taxedTotalCents, type AppointmentSaleTax } from "@/lib/billing/tax/sale-tax-rate";

export type CheckoutFeeDraft = {
  referenceCents: number;
  finalFee: string;
  received: string | null;
  reason: string;
};

export function createCheckoutFeeDraft(referenceCents: number): CheckoutFeeDraft {
  return { referenceCents, finalFee: centsToAmountInputValue(referenceCents), received: null, reason: "" };
}

// Constraint: an insured visit's fee starts empty, so the insurer's part is never one click away.
function emptyUnlessChanged(draft: CheckoutFeeDraft): CheckoutFeeDraft {
  return draft.received === null && draft.finalFee === centsToAmountInputValue(draft.referenceCents) ? { ...draft, finalFee: "" } : draft;
}

export function splitBillFeeFields(draft: CheckoutFeeDraft | undefined, quoteCents: number, purpose = "splitting this payment"):
  | { ok: true; fields: { reference_fee_cents: string; final_amount_dollars?: string; adjustment_reason?: string } }
  | { ok: false; message: string } {
  const seen = { reference_fee_cents: String(quoteCents) };
  if (!draft) return { ok: true, fields: seen };
  if (draft.referenceCents !== quoteCents) return { ok: false, message: `The booked fee changed. Review the current fee before ${purpose}.` };
  const finalCents = checkoutDraftAmount(draft.finalFee);
  if (finalCents === null) return { ok: false, message: `Enter a valid fee before ${purpose}.` };
  if (finalCents === quoteCents) return { ok: true, fields: seen };
  const reason = draft.reason.trim();
  if (!reason) return { ok: false, message: `Add a reason for the changed fee before ${purpose}.` };
  return { ok: true, fields: { ...seen, final_amount_dollars: (finalCents / 100).toFixed(2), adjustment_reason: reason } };
}

export function checkoutDraftAmount(raw: string): number | null {
  const value = parseCadAmountToCents(raw, SESSION_PAYMENT_AMOUNT_CEILING_CENTS);
  return value.ok ? value.cents : null;
}

export function checkoutTaxedFinalCents(draft: CheckoutFeeDraft, saleTax?: AppointmentSaleTax | null): number | null {
  const final = checkoutDraftAmount(draft.finalFee);
  if (final === null || saleTax?.kind === "refused") return null;
  return saleTax ? taxedTotalCents(final, saleTax) : final;
}

function receivedInput(draft: CheckoutFeeDraft, saleTax?: AppointmentSaleTax | null): string {
  if (draft.received !== null) return draft.received;
  if (saleTax?.kind === "refused") return "";
  const taxed = checkoutTaxedFinalCents(draft, saleTax);
  return taxed === null ? draft.finalFee : centsToAmountInputValue(taxed);
}

export function checkoutReceivedCents(draft: CheckoutFeeDraft, saleTax?: AppointmentSaleTax | null): number | null {
  return checkoutDraftAmount(receivedInput(draft, saleTax));
}

export function isReceivedMethod(method: CheckoutMethod | null | undefined) {
  return method === "paid_cash" || method === "paid_e_transfer" || method === "paid_other_external";
}

export function useCheckoutFeeDraft(referenceCents: number | null, initial?: CheckoutFeeDraft, startEmpty = false) {
  const [edited, setDraft] = useState(initial && startEmpty ? emptyUnlessChanged(initial) : initial);
  const draft = referenceCents === null || referenceCents <= 0 ? undefined
    : edited?.referenceCents === referenceCents ? edited
    : startEmpty ? emptyUnlessChanged(createCheckoutFeeDraft(referenceCents)) : createCheckoutFeeDraft(referenceCents);
  return [draft, setDraft] as const;
}

export function writeFeeAdjustment(fd: FormData, draft: CheckoutFeeDraft, finalCents: number) {
  fd.set("reference_fee_cents", String(draft.referenceCents));
  fd.set("final_fee_cents", String(finalCents));
  if (draft.referenceCents !== finalCents) fd.set("fee_adjustment_reason", draft.reason.trim());
}

export function waivedVisitData(appointmentId: string, draft: CheckoutFeeDraft, note?: FormDataEntryValue | null) {
  const fd = new FormData();
  fd.set("appointment_id", appointmentId);
  fd.set("amount_cents", String(draft.referenceCents));
  writeFeeAdjustment(fd, draft, 0);
  if (typeof note === "string" && note.trim()) fd.set("note", note.trim());
  return fd;
}

export function settlementFormData(input: {
  appointmentId: string;
  method: Exclude<CheckoutMethod, "stripe" | "waived">;
  draft: CheckoutFeeDraft | undefined;
  saleTax: AppointmentSaleTax | null | undefined;
  receivedCents: number | null;
  note?: string;
}): { ok: true; fd: FormData } | { ok: false; error: string } {
  const { draft, method, saleTax } = input;
  const finalCents = draft ? checkoutDraftAmount(draft.finalFee) : null;
  if (draft && (finalCents === null || (finalCents !== draft.referenceCents && !draft.reason.trim()))) {
    return { ok: false, error: finalCents === null ? "Enter a valid final fee." : "Enter a reason for the adjusted fee." };
  }
  if (saleTax?.kind === "refused") return { ok: false, error: saleTax.message };
  const dueCents = draft ? checkoutTaxedFinalCents(draft, saleTax) : null;
  const cents = draft && method === "still_owes" ? dueCents
    : draft && !isReceivedMethod(method) ? finalCents : input.receivedCents;
  if (isReceivedMethod(method) && (cents === 0 || (cents !== null && dueCents !== null && cents > dueCents))) {
    return { ok: false, error: "Enter a positive amount received up to the final fee. Choose Still owes if nothing was received." };
  }
  if (cents === null) return { ok: false, error: "Enter an amount like 45 or 45.00." };
  const fd = new FormData();
  fd.set("appointment_id", input.appointmentId);
  fd.set("amount_cents", String(cents));
  if (draft && finalCents !== null) writeFeeAdjustment(fd, draft, finalCents);
  if (input.note?.trim()) fd.set("note", input.note.trim());
  fd.set("method", method);
  return { ok: true, fd };
}

export function CheckoutFeeFields({draft, onChange, currency, showReceived, showDue = true, disabled = false, saleTax = null}: {
  draft: CheckoutFeeDraft;
  onChange: (next: CheckoutFeeDraft) => void;
  currency: PaymentCurrency | null;
  showReceived: boolean;
  showDue?: boolean;
  disabled?: boolean;
  saleTax?: AppointmentSaleTax | null;
}) {
  const final = checkoutDraftAmount(draft.finalFee);
  const due = checkoutTaxedFinalCents(draft, saleTax);
  const received = checkoutReceivedCents(draft, saleTax);
  const taxLine = final !== null && saleTax ? formatSaleTaxLine(saleTaxBreakdown(final, saleTax)) : null;
  const inputClass = "mt-1 block min-h-[44px] w-full rounded-md border border-neutral-300 px-3 py-2 text-sm tabular-nums dark:border-neutral-700 dark:bg-neutral-950";
  return (
    <fieldset disabled={disabled} className="grid gap-3 sm:grid-cols-2">
      {showDue && <CheckoutAmount data-testid="checkout-amount-due" className="sm:col-span-2" label="Amount due" value={due === null ? null : formatMoney(due, currency)} />}
      <label className="text-sm font-medium">
        Final fee{currency && ` (${currencyLabel(currency)})`}
        <input aria-label="Final fee" data-testid="checkout-final-fee" inputMode="decimal" maxLength={16} autoComplete="off"
          className={inputClass} value={draft.finalFee} onChange={e => onChange({...draft, finalFee: e.target.value})} />
        <span className="mt-1 block text-xs font-normal text-neutral-600 dark:text-neutral-400">
          Booked fee {formatMoney(draft.referenceCents, currency)}
        </span>
        {saleTax?.kind === "refused" && (
          <span data-testid="checkout-tax-refused" role="status" className="mt-1 block text-xs font-normal text-amber-800 dark:text-amber-300">
            {saleTax.message}
          </span>
        )}
        {taxLine && (
          <span data-testid="checkout-tax-breakdown" className="mt-1 block text-xs font-normal text-neutral-600 dark:text-neutral-400">
            {taxLine}
          </span>
        )}
      </label>
      {showReceived && final !== 0 && <label className="text-sm font-medium">
        Amount received{currency && ` (${currencyLabel(currency)})`}
        <input aria-label="Amount received" data-testid="settlement-amount" inputMode="decimal" maxLength={16} autoComplete="off"
          className={inputClass} value={receivedInput(draft, saleTax)}
          onChange={e => onChange({...draft, received: e.target.value})} />
        {received !== null && due !== null && received > 0 && received < due && (
          <span className="mt-1 block text-xs font-normal">Balance remaining {formatMoney(due - received, currency)}</span>
        )}
      </label>}
      {final !== draft.referenceCents && <label className="text-sm font-medium sm:col-span-2">
        Reason for adjustment
        <input aria-label="Reason for price adjustment" data-testid="checkout-fee-reason" maxLength={SESSION_PAYMENT_ADJUSTMENT_REASON_MAX_LENGTH}
          className={inputClass} required value={draft.reason} onChange={e => onChange({...draft, reason: e.target.value})} />
      </label>}
    </fieldset>
  );
}

export function WaiverFeeFields({ referenceCents, reason, onReasonChange, currency, disabled = false }: {
  referenceCents: number;
  reason: string;
  onReasonChange: (reason: string) => void;
  currency: PaymentCurrency | null;
  disabled?: boolean;
}) {
  return (
    <fieldset disabled={disabled} className="mt-3 grid gap-3">
      <CheckoutAmount data-testid="checkout-amount-due" label="Amount due" value={formatMoney(0, currency)} note="No payment will be taken." />
      <div className="flex items-center justify-between text-sm">
        <span className="text-neutral-600 dark:text-neutral-400">Original fee</span>
        <span className="font-medium tabular-nums">{formatMoney(referenceCents, currency)}</span>
      </div>
      <label className="text-sm font-medium">
        Reason for waiver
        <input aria-label="Reason for waiver" data-testid="checkout-fee-reason"
          className="mt-1 block min-h-[44px] w-full rounded-md border border-neutral-300 px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
          maxLength={SESSION_PAYMENT_ADJUSTMENT_REASON_MAX_LENGTH} required
          value={reason} onChange={e => onReasonChange(e.target.value)} />
      </label>
    </fieldset>
  );
}
