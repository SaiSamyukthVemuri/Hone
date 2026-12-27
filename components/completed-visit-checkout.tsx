"use client";

import { emitCheckoutComplete } from "@/lib/sounds/checkout";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { CHOOSE_METHOD_FIRST, CheckoutMethodPicker, type CheckoutMethod } from "@/components/checkout-method-picker";
import {
  CheckoutFeeFields, WaiverFeeFields, checkoutDraftAmount, checkoutReceivedCents, checkoutTaxedFinalCents, createCheckoutFeeDraft,
  isReceivedMethod, settlementFormData, waivedVisitData, type CheckoutFeeDraft,
} from "@/components/checkout-fee-fields";
import { QuickCheckoutModal } from "@/components/quick-checkout-modal";
import { usePressGuard } from "@/components/use-press-guard";
import { getQuickCheckoutContextAction, type QuickCheckoutContextResult } from "@/app/(app)/quick-checkout-actions";
import { getSplitStateAction } from "@/app/(app)/visit-payment-actions";
import {
  recordAppointmentSettlementAction, supersedeAppointmentSettlementAction, waiveAppointmentFeeAction,
  type SettlementActionResult,
} from "@/app/(app)/appointment-settlement-actions";
import { parseCadAmountToCents, centsToAmountInputValue } from "@/lib/billing/cad-amount";
import { currencyLabel, formatMoney } from "@/lib/billing/payment-jurisdiction";
import { plainCardBlock } from "@/lib/billing/session-payment-blocked-copy";
import { formatRecordedTax } from "@/lib/billing/tax/recorded-sale-tax";
import { splitCurrency } from "@/lib/finance/statement-money";
import { savedCardLabel } from "@/lib/payment-methods/card-label";
import type { AppointmentSettlementContext } from "@/lib/billing/quick-checkout";
import { SESSION_PAYMENT_AMOUNT_CEILING_CENTS } from "@/lib/billing/session-payment-types";

type Settlement = AppointmentSettlementContext;

export type CompletedCheckoutRoute =
  | { kind: "new"; settlement: Settlement }
  | { kind: "owed"; settlement: Settlement; settledId: string; owedCents: number }
  | { kind: "full" };

export function completedCheckoutRoute(ctx: QuickCheckoutContextResult, split: { enabled: boolean; billed: boolean; insurance?: boolean }): CompletedCheckoutRoute {
  const s = ctx.settlement;
  if (!ctx.isOwner || split.billed || split.insurance || !s?.canRecord || (s.quotedAmountCents ?? 0) <= 0) return { kind: "full" };
  if (ctx.ok && ctx.eligibility.existingAttempts.length > 0) return { kind: "full" };
  if (s.settledMethod === null) return split.enabled ? { kind: "full" } : { kind: "new", settlement: s };
  if (s.settledMethod === "still_owes" && s.settledId && (s.settledAmountCents ?? 0) > 0) {
    return { kind: "owed", settlement: s, settledId: s.settledId, owedCents: s.settledAmountCents! };
  }
  return { kind: "full" };
}

function cardBlock(ctx: QuickCheckoutContextResult): string | undefined {
  if (ctx.ok) return ctx.eligibility.eligible ? undefined : plainCardBlock(ctx.eligibility.blockingReasons)[0];
  return ctx.cardChartOpenable ? undefined : "A treatment chart is needed for card checkout.";
}

const COLLECTED_REASON = "Payment received for the amount owed.";

export function CompletedVisitCheckout({ appointmentId, onClose, stayOnPage = false }: {
  appointmentId: string;
  onClose: () => void;
  stayOnPage?: boolean;
}) {
  const router = useRouter();
  const [ctx, setCtx] = useState<QuickCheckoutContextResult | null>(null);
  const [route, setRoute] = useState<CompletedCheckoutRoute | null>(null);
  const [card, setCard] = useState<{ draft?: CheckoutFeeDraft } | null>(null);
  const [method, setMethod] = useState<CheckoutMethod | null>(null);
  const [draft, setDraft] = useState<CheckoutFeeDraft | undefined>();
  const [waiverReason, setWaiverReason] = useState("");
  const [received, setReceived] = useState("");
  const [reason, setReason] = useState(COLLECTED_REASON);
  const [error, setError] = useState<string | null>(null);
  const [recordedBefore, setRecordedBefore] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const submitted = useRef(false);

  useEffect(() => {
    let live = true;
    Promise.all([
      getQuickCheckoutContextAction(appointmentId),
      getSplitStateAction(appointmentId).catch(() => ({ enabled: false, state: null, insurance: "unreadable" as const })),
    ]).then(([next, split]) => {
      if (!live) return;
      const decided = completedCheckoutRoute(next, { enabled: Boolean(split.enabled), billed: Boolean(split.state?.ledger.bill), insurance: Boolean(split.insurance) });
      setCtx(next);
      setRoute(decided);
      if (decided.kind === "new") setDraft(createCheckoutFeeDraft(decided.settlement.quotedAmountCents ?? 0));
      if (decided.kind === "owed") setReceived(centsToAmountInputValue(decided.owedCents));
      if (decided.kind !== "full") setMethod(cardBlock(next) ? null : "stripe");
    }).catch(() => { if (live) setRoute({ kind: "full" }); });
    return () => { live = false; };
  }, [appointmentId]);

  const settlement = route && route.kind !== "full" ? route.settlement : null;
  const currency = settlement?.currency ?? null;
  const saleTax = settlement?.saleTax ?? null;
  const stripeUnavailable = ctx ? cardBlock(ctx) : undefined;
  const savedCard = ctx?.ok ? savedCardLabel(ctx.eligibility.card) : null;
  const owed = route?.kind === "owed" ? route : null;
  const finalCents = draft ? checkoutDraftAmount(draft.finalFee) : null;
  const waiver = !owed && (method === "waived" || finalCents === 0);
  const owedParse = owed ? parseCadAmountToCents(received, SESSION_PAYMENT_AMOUNT_CEILING_CENTS) : null;
  const receivedCents = owedParse ? (owedParse.ok ? owedParse.cents : null) : draft ? checkoutReceivedCents(draft, saleTax) : null;
  const dueCents = draft ? checkoutTaxedFinalCents(draft, saleTax) : null;
  const owedTax = owed ? formatRecordedTax(owed.settlement.settledFeeTax, (c) => splitCurrency(formatMoney(c, currency)).amount) : null;
  const money = (cents: number | null) => cents === null ? "" : ` ${formatMoney(cents, currency)}`;

  const confirmLabel = !route ? "Loading…"
    : !method ? "Record payment"
    : method === "stripe" ? `Continue to card${dueCents !== null || owed ? ` ·${money(owed ? owed.owedCents : dueCents)}` : ""}`
    : waiver ? "Record waiver"
    : method === "still_owes" ? "Record amount owed"
    : `Record${money(receivedCents)}`;
  const press = usePressGuard(confirmLabel, !method || pending);
  const chooseId = useId();

  if (route?.kind === "full" || card) {
    return (
      <QuickCheckoutModal open stayOnPage={stayOnPage} appointmentId={appointmentId} onClose={onClose}
        initialMethod={card ? "stripe" : undefined} initialFeeDraft={card?.draft} />
    );
  }

  if (recordedBefore) {
    // Constraint: a refresh can take this dialog off the page, so it waits until the answer was read.
    return (
      <ConfirmDialog key="recorded-before" open title="Checkout" description="This visit already has a payment record." error={recordedBefore}
        cancelLabel="Close" onCancel={() => { router.refresh(); onClose(); }} />
    );
  }

  function build(): { action: (fd: FormData) => Promise<SettlementActionResult>; fd: FormData } | string {
    if (!route || route.kind === "full" || !method || method === "stripe") return "Choose how the visit was paid.";
    if (owed) {
      if (!isReceivedMethod(method)) return "Choose how the money was received.";
      if (receivedCents === null || receivedCents <= 0) return "Enter an amount like 45 or 45.00.";
      if (!reason.trim()) return "Say why you are updating this record.";
      const fd = new FormData();
      fd.set("settlement_id", owed.settledId);
      fd.set("appointment_id", appointmentId);
      fd.set("method", method);
      fd.set("amount_cents", String(receivedCents));
      fd.set("reason", reason.trim());
      return { action: supersedeAppointmentSettlementAction, fd };
    }
    if (!draft) return "No fee could be confirmed for this visit.";
    if (method === "waived" || waiver) {
      const why = method === "waived" ? waiverReason : draft.reason;
      if (!why.trim()) return "Enter a reason for the fee waiver.";
      return { action: waiveAppointmentFeeAction, fd: waivedVisitData(appointmentId, { ...draft, finalFee: "0.00", received: null, reason: why }) };
    }
    const built = settlementFormData({ appointmentId, method, draft, saleTax, receivedCents });
    return built.ok ? { action: recordAppointmentSettlementAction, fd: built.fd } : built.error;
  }

  function confirm() {
    if (!press.accepts() || pending || submitted.current || !route) return;
    if (method === "stripe") {
      setCard({ draft: draft && (checkoutDraftAmount(draft.finalFee) !== draft.referenceCents || draft.received) ? draft : undefined });
      return;
    }
    const plan = build();
    if (typeof plan === "string") { setError(plan); return; }
    setError(null);
    submitted.current = true;
    startTransition(async () => {
      try {
        const result = await plan.action(plan.fd);
        if (!result.ok) {
          submitted.current = false;
          if (result.code === "already_settled") setRecordedBefore(result.message);
          else setError(result.message);
          return;
        }
        if (isReceivedMethod(method)) emitCheckoutComplete();
        router.refresh();
        onClose();
      } catch {
        submitted.current = false;
        setError("Could not verify the payment. Refresh checkout before retrying.");
      }
    });
  }

  return (
    <ConfirmDialog
      open
      title="Checkout"
      description={owed ? "Records the payment for the amount this client still owes. The original record is kept."
        : waiver ? "Waives the fee for this completed visit." : method === "stripe" ? "You confirm the card charge next."
        : "Records the payment for this completed visit."}
      confirmLabel={confirmLabel}
      busyLabel="Recording…"
      pending={pending}
      error={error}
      confirmNote={press.refusal}
      confirmProps={{ ...press.buttonProps, "aria-describedby": route && !method ? chooseId : undefined }}
      onConfirm={confirm}
      onCancel={() => { if (!pending) onClose(); }}
    >
      {!route ? (
        <p role="status" className="mt-3 text-sm">Loading checkout…</p>
      ) : (
        <div className="mt-4">
          <p role="status" className="sr-only">{press.announcement}</p>
          {owed ? (
            <div data-testid="checkout-owed" className="mb-3 grid gap-3 sm:grid-cols-2">
              <p className="text-sm sm:col-span-2">Still owes <strong className="tabular-nums">{formatMoney(owed.owedCents, currency)}</strong>{owedTax && <span data-testid="checkout-owed-tax" className="block text-xs text-neutral-600 dark:text-neutral-400">{owedTax}</span>}</p>
              {method !== "stripe" && <>
                <label className="text-sm font-medium">
                  Amount received{currency && ` (${currencyLabel(currency)})`}
                  <input aria-label="Amount received" data-testid="checkout-owed-received" inputMode="decimal" maxLength={16} autoComplete="off"
                    disabled={pending} value={received} onChange={e => { press.changedByPerson(); setReceived(e.target.value); }}
                    className="mt-1 block min-h-[44px] w-full rounded-md border border-neutral-300 px-3 py-2 text-sm tabular-nums dark:border-neutral-700 dark:bg-neutral-950" />
                </label>
                <label className="text-sm font-medium">
                  Note for the record
                  <input aria-label="Note for the record" data-testid="checkout-owed-reason" maxLength={500}
                    disabled={pending} value={reason} onChange={e => setReason(e.target.value)}
                    className="mt-1 block min-h-[44px] w-full rounded-md border border-neutral-300 px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950" />
                </label>
              </>}
            </div>
          ) : draft && method !== "waived" ? (
            <CheckoutFeeFields draft={draft} currency={currency} onChange={next => { press.changedByPerson(); setDraft(next); }}
              showReceived={isReceivedMethod(method) && finalCents !== 0} disabled={pending} saleTax={saleTax} />
          ) : null}
          <div className="mt-3">
            <CheckoutMethodPicker
              method={method}
              onSelect={next => {
                press.changedByPerson();
                if (next === "waived" && method !== "waived") setWaiverReason("");
                setError(null);
                setMethod(next);
              }}
              isOwner
              omit={owed ? ["still_owes", "waived"] : undefined}
              disabled={pending}
              stripeUnavailable={stripeUnavailable}
              savedCard={savedCard}
            />
          </div>
          {!method && <p id={chooseId} className="mt-3 text-sm">{CHOOSE_METHOD_FIRST}</p>}
          {method === "waived" && draft && <WaiverFeeFields referenceCents={draft.referenceCents}
            reason={waiverReason} onReasonChange={setWaiverReason} currency={currency} disabled={pending} />}
        </div>
      )}
    </ConfirmDialog>
  );
}
