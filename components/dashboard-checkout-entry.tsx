"use client";

import { emitCheckoutComplete } from "@/lib/sounds/checkout";
import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { MarkAppointmentCompleteControl } from "@/components/appointment/mark-complete-control";
import { CheckoutMethodPicker, type CheckoutMethod } from "@/components/checkout-method-picker";
import { getDashboardCheckoutQuoteAction, getDashboardCheckoutStateAction } from "@/app/(app)/quick-checkout-actions";
import {
  CheckoutFeeFields, WaiverFeeFields, checkoutDraftAmount, checkoutReceivedCents, checkoutTaxedFinalCents, createCheckoutFeeDraft,
  isReceivedMethod, settlementFormData, waivedVisitData, type CheckoutFeeDraft,
} from "@/components/checkout-fee-fields";
import type { AppointmentSaleTax } from "@/lib/billing/tax/sale-tax-rate";
import { formatMoney, type PaymentCurrency } from "@/lib/billing/payment-jurisdiction";
import { finishVisitAndWaiveFeeAction, recordAppointmentSettlementAction } from "@/app/(app)/appointment-settlement-actions";
import { markAppointmentCompleteAction } from "@/app/(app)/calendar/actions";
import { QuickCheckoutModal } from "@/components/quick-checkout-modal";
import { usePressGuard } from "@/components/use-press-guard";
import type { AppointmentPaymentState } from "@/lib/billing/appointment-payment-state";
import type { CardOnFileStatus } from "@/lib/payment-methods/card-on-file";

type CheckoutLive = { paymentState: AppointmentPaymentState; cardOnFile: CardOnFileStatus | null | undefined; chartOpenable: boolean; savedCard?: string | null };

function unavailableReason({ paymentState, cardOnFile: card, chartOpenable }: CheckoutLive) {
  return paymentState === "no_session" && !chartOpenable
    ? "A treatment chart is needed for card checkout."
    : card === "no_card"
    ? "This client has no saved card."
    : card === "unavailable"
      ? "Card status could not be verified."
      : undefined;
}

const isNewPayment = (state: AppointmentPaymentState) => state === "chargeable" || state === "no_session";
const alreadyRecorded = (state: AppointmentPaymentState) => !isNewPayment(state) && state !== "free" && state !== "unavailable";
const RECHECK_MS = 5000;
// Constraint: the first two reads run one after the other, so this gives each about four seconds.
const FIRST_READS_MS = 8000;
// Constraint: a default that comes "late", after the button was usable, never records a payment by itself.
type FirstReads = "checking" | "in_time" | "late";

function defaultMethod(live: CheckoutLive): CheckoutMethod | null {
  if ((live.paymentState === "no_session" && !live.chartOpenable) || live.cardOnFile === "no_card") return "paid_e_transfer";
  return live.cardOnFile === "card_on_file" ? "stripe" : null;
}

export function DashboardCheckoutEntry({
  appointmentId,
  startsAt,
  status,
  paymentState,
  cardOnFile,
  chartOpenable = false,
  visitLabel,
  buttonClassName,
  externalTrigger,
  stayOnPage = false,
  children,
}: {
  appointmentId: string;
  startsAt: string;
  status: "confirmed" | "completed";
  paymentState: AppointmentPaymentState;
  cardOnFile?: CardOnFileStatus | null;
  chartOpenable?: boolean;
  children: ReactNode;
  visitLabel?: string;
  buttonClassName?: string;
  externalTrigger?: RefObject<(() => void) | null>;
  stayOnPage?: boolean;
}) {
  const [method, setMethod] = useState<CheckoutMethod | null>(null);
  const [open, setOpen] = useState(false);
  const [feeDraft, setFeeDraft] = useState<CheckoutFeeDraft | undefined>();
  const [currency, setCurrency] = useState<PaymentCurrency | null>(null);
  const [waiverReason, setWaiverReason] = useState("");
  const [settleFailure, setSettleFailure] = useState<string | null>(null);
  const [saleTax, setSaleTax] = useState<AppointmentSaleTax | null>(null);
  const [splitEnabled, setSplitEnabled] = useState(false);
  const [insured, setInsured] = useState(false);
  const [reads, setReads] = useState<FirstReads>("in_time");
  const [fresh, setFresh] = useState<CheckoutLive | null>(null);
  const quoteRequest = useRef(0);
  const methodChosen = useRef(false);
  const readInFlight = useRef<number | null>(null);
  const unavailableNow = useRef(false);
  const methodNow = useRef(method);
  methodNow.current = method;
  const [announce, setAnnounce] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [picked, setPicked] = useState<CheckoutMethod | null>(null);
  const offered = isNewPayment(paymentState);
  const recordedElsewhere = fresh !== null && alreadyRecorded(fresh.paymentState);
  const newPayment = offered && !recordedElsewhere;
  const live: CheckoutLive = fresh && isNewPayment(fresh.paymentState) ? fresh : { paymentState, cardOnFile, chartOpenable };
  const existingOutcome = paymentState === "settled_owing" || paymentState === "refunded_full";
  const stripeUnavailable = unavailableReason(live);
  unavailableNow.current = Boolean(stripeUnavailable);

  const readFresh = useCallback((request: number) => {
    if (readInFlight.current === request) return Promise.resolve();
    readInFlight.current = request;
    return getDashboardCheckoutStateAction(appointmentId).then(state => {
      if (request !== quoteRequest.current || !state || !(isNewPayment(state.paymentState) || alreadyRecorded(state.paymentState))) return;
      setFresh(state);
      if (alreadyRecorded(state.paymentState)) return;
      if (!methodChosen.current && unavailableNow.current && !unavailableReason(state)) setAnnounce(true);
      if (methodChosen.current && !(methodNow.current === "stripe" && unavailableReason(state))) return;
      const found = defaultMethod(state);
      // Constraint: a check may select Card or nothing, never a method that records.
      const next = found === "stripe" || found === methodNow.current ? found : null;
      if (next === methodNow.current) return;
      setMethod(next);
      setReads(r => r === "in_time" ? "late" : r);
    }).catch(() => {
    }).finally(() => { if (readInFlight.current === request) readInFlight.current = null; });
  }, [appointmentId]);

  useEffect(() => {
    if (!dialogOpen || status !== "confirmed" || !newPayment || !stripeUnavailable) return;
    const request = quoteRequest.current;
    const recheck = () => { if (document.visibilityState === "visible") void readFresh(request); };
    document.addEventListener("visibilitychange", recheck);
    window.addEventListener("focus", recheck);
    const timer = window.setInterval(recheck, RECHECK_MS);
    return () => {
      document.removeEventListener("visibilitychange", recheck);
      window.removeEventListener("focus", recheck);
      window.clearInterval(timer);
    };
  }, [dialogOpen, status, newPayment, stripeUnavailable, readFresh]);

  function openCheckout() {
    const request = ++quoteRequest.current;
    setFeeDraft(undefined);
    setWaiverReason("");
    setSettleFailure(null);
    setCurrency(null);
    setSaleTax(null);
    setSplitEnabled(false);
    setInsured(false);
    setReads(offered ? "checking" : "in_time");
    press.changedByPerson();
    setFresh(null);
    methodChosen.current = false;
    setPicked(null);
    readInFlight.current = null;
    setAnnounce(false);
    setDialogOpen(true);
    if (offered) {
      const firstReads = (result: FirstReads) => {
        if (request === quoteRequest.current) setReads(r => r === "checking" ? result : r);
      };
      const state = readFresh(request);
      const price = getDashboardCheckoutQuoteAction(appointmentId).then(quote => {
        if (request !== quoteRequest.current || !quote) return;
        setFeeDraft(createCheckoutFeeDraft(quote.referenceCents));
        setCurrency(quote.currency);
        setSaleTax(quote.saleTax ?? null);
        setSplitEnabled(quote.splitEnabled === true);
        setInsured("insured" in quote && quote.insured === true);
      }).catch(() => {
      });
      void Promise.all([state, price]).then(() => firstReads("in_time"));
      window.setTimeout(() => firstReads("late"), FIRST_READS_MS);
    }
    if (!offered) {
      setMethod(null);
    } else {
      setMethod(defaultMethod({ paymentState, cardOnFile, chartOpenable }));
    }
  }

  const finalCents = feeDraft ? checkoutDraftAmount(feeDraft.finalFee) : null;
  const dueCents = feeDraft ? checkoutTaxedFinalCents(feeDraft, saleTax) : null;
  const confirmationCents = feeDraft && isReceivedMethod(method)
    ? checkoutReceivedCents(feeDraft, saleTax)
    : dueCents;
  const freeVisit = feeDraft?.referenceCents === 0;
  const reviewCard = method === "stripe" && !freeVisit && finalCents !== 0;
  const reviewWaiver = newPayment && !freeVisit && (method === "waived" || finalCents === 0);
  const explicitWaiver = method === "waived";
  const waivedDraft = feeDraft && reviewWaiver ? {
    ...feeDraft, finalFee: "0.00", received: null, reason: explicitWaiver ? waiverReason : feeDraft.reason,
  } : undefined;
  async function finishAndWaive() {
    if (!waivedDraft || waivedDraft.referenceCents <= 0) {
      return { ok: false as const, error: "The original fee could not be confirmed. Reopen checkout before waiving it." };
    }
    if (!waivedDraft.reason.trim()) {
      return { ok: false as const, error: "Enter a reason for the fee waiver." };
    }
    return finishVisitAndWaiveFeeAction(waivedVisitData(appointmentId, waivedDraft));
  }
  const recordMethod = newPayment && feeDraft && !freeVisit && !reviewWaiver && !splitEnabled && (reads !== "late" || picked === method)
    && (isReceivedMethod(method) || method === "still_owes") ? method : null;
  async function finishAndRecord() {
    if (!recordMethod) return { ok: false as const, error: "Choose how the visit was paid." };
    const built = settlementFormData({
      appointmentId, method: recordMethod, draft: feeDraft, saleTax,
      receivedCents: feeDraft ? checkoutReceivedCents(feeDraft, saleTax) : null,
    });
    if (!built.ok) return { ok: false as const, error: built.error };
    const visit = new FormData();
    visit.set("appointment_id", appointmentId);
    const completed = await markAppointmentCompleteAction(visit);
    if (!completed.ok) return { ok: false as const, error: completed.error || "The appointment could not be completed. Refresh and try again." };
    const recorded = await recordAppointmentSettlementAction(built.fd);
    if (!recorded.ok) return { ok: false as const, completed: true, error: recorded.message };
    if (isReceivedMethod(recordMethod)) emitCheckoutComplete();
    return { ok: true as const, message: recordMethod === "still_owes" ? "Amount owed recorded." : "Payment recorded." };
  }
  const amount = (cents: number | null) => cents === null ? "" : ` · ${formatMoney(cents, currency)}`;
  const checking = newPayment && reads === "checking";
  const confirmLabel = checking ? "Checking price…"
    : freeVisit || !newPayment ? "Complete appointment"
    : reviewWaiver ? "Confirm waiver"
    : reviewCard && insured ? "Complete appointment"
    : reviewCard ? `Continue to card${amount(dueCents)}`
    : recordMethod === "still_owes" ? "Record amount owed"
    : recordMethod ? (confirmationCents === null ? "Record payment" : `Record ${formatMoney(confirmationCents, currency)}`)
    : "Complete appointment";
  const press = usePressGuard(confirmLabel, checking, true);
  const confirmDescription = checking ? "Checking the price and payment status for this visit."
    : recordedElsewhere ? "This visit already has a payment record. Completes the appointment and shows that record."
    : freeVisit ? "Completes the appointment. No payment is due."
    : reviewWaiver ? "Completes the appointment and waives its fee."
    : insured ? "Completes the appointment. You take the client's part next."
    : reviewCard ? "Completes the appointment. You confirm the card charge next."
    : recordMethod ? "Completes the appointment and records this payment."
    : "Completes the appointment. Choose how it was paid next.";

  return (
    <>
      {(status === "completed" || !offered) && children}
      {settleFailure && <p role="alert" className="text-xs text-red-700 dark:text-red-400">{settleFailure}</p>}
      {status === "confirmed" && (
        <MarkAppointmentCompleteControl
          appointmentId={appointmentId}
          startsAt={startsAt}
          buttonClassName={buttonClassName}
          externalTrigger={externalTrigger}
          checkout={offered || existingOutcome ? {
            visitLabel,
            confirmLabel,
            confirmDescription,
            press,
            finishAndSettle: reviewWaiver ? finishAndWaive : recordMethod ? finishAndRecord : undefined,
            onSettleFailure: error => {
              ++quoteRequest.current;
              setDialogOpen(false);
              setSettleFailure(error);
              setOpen(!reviewWaiver);
            },
            onOpen: openCheckout,
            onCancel: () => { ++quoteRequest.current; setDialogOpen(false); },
            onCompleted: () => {
              ++quoteRequest.current;
              setDialogOpen(false);
              setOpen(!freeVisit && !reviewWaiver && !recordMethod);
            },
            choices: newPayment ? busy => freeVisit ? (
              <p role="status" className="mt-3 text-sm font-medium">No payment due</p>
            ) : (
              <div className="mt-4">
                {feeDraft && !explicitWaiver ? (
                  <CheckoutFeeFields draft={feeDraft} currency={currency} onChange={next => { press.changedByPerson(); setFeeDraft(next); }}
                    showReceived={isReceivedMethod(method) && finalCents !== 0 && !insured} showDue={!insured} disabled={busy} saleTax={saleTax} />
                ) : !feeDraft ? (
                  <p role="status" className="mb-3 text-xs text-neutral-600 dark:text-neutral-400">
                    {checking ? "Loading visit fee…" : "No fee could be confirmed for this visit, so nothing is treated as free. Check the fee before you finish the visit."}
                  </p>
                ) : null}
                <p role="status" className="mb-2 text-xs text-neutral-600 dark:text-neutral-400">
                  {!method && stripeUnavailable ? `Card is not available. ${stripeUnavailable} Choose a payment method.`
                    : announce && !stripeUnavailable && !picked ? "Card is now available for this visit." : null}
                </p>
                <p role="status" className="sr-only">{press.announcement}</p>
                <CheckoutMethodPicker
                  method={method}
                  onSelect={m => {
                    if (m === "waived" && method !== "waived") setWaiverReason(finalCents === 0 ? feeDraft?.reason ?? "" : "");
                    methodChosen.current = true; setPicked(m); setMethod(m); press.changedByPerson();
                  }}
                  isOwner
                  disabled={busy}
                  stripeUnavailable={stripeUnavailable}
                  savedCard={live.savedCard ?? null}
                />
                {explicitWaiver && waivedDraft && <WaiverFeeFields referenceCents={waivedDraft.referenceCents}
                  reason={waiverReason} onReasonChange={setWaiverReason} currency={currency} disabled={busy} />}
                {reviewWaiver && !explicitWaiver && <p role="status" className="mt-3 text-sm text-neutral-700 dark:text-neutral-300">No payment will be taken.</p>}
              </div>
            ) : undefined,
          } : undefined}
        />
      )}
      {open && (
        <QuickCheckoutModal
          appointmentId={appointmentId}
          open
          initialMethod={picked ? method ?? undefined : method && !stripeUnavailable ? "stripe" : undefined}
          initialFeeDraft={feeDraft}
          stayOnPage={stayOnPage}
          notice={settleFailure ?? undefined}
          onAnswered={() => setSettleFailure(null)}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
