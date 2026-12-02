"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { MarkAppointmentCompleteControl } from "@/components/appointment/mark-complete-control";
import { CheckoutMethodPicker, type CheckoutMethod } from "@/components/checkout-method-picker";
import { getDashboardCheckoutQuoteAction, getDashboardCheckoutStateAction } from "@/app/(app)/quick-checkout-actions";
import { CheckoutFeeFields, checkoutDraftAmount, createCheckoutFeeDraft, isReceivedMethod, type CheckoutFeeDraft } from "@/components/checkout-fee-fields";
import { formatMoney, type PaymentCurrency } from "@/lib/billing/payment-jurisdiction";
import { QuickCheckoutModal } from "@/components/quick-checkout-modal";
import type { AppointmentPaymentState } from "@/lib/billing/appointment-payment-state";
import type { CardOnFileStatus } from "@/lib/payment-methods/card-on-file";

function unavailableReason(state: AppointmentPaymentState, card: CardOnFileStatus | null | undefined) {
  return state === "no_session"
    ? "A treatment chart is needed for card checkout."
    : card === "no_card"
      ? "This client has no saved card."
      : card === "unavailable"
        ? "Card status could not be verified."
        : undefined;
}

const isNewPayment = (state: AppointmentPaymentState) => state === "chargeable" || state === "no_session";
// While the dialog stays open and Stripe is unavailable, the facts are re-read on focus, on becoming visible and on this interval.
const RECHECK_MS = 5000;

function defaultMethod(state: AppointmentPaymentState, card: CardOnFileStatus | null | undefined): CheckoutMethod | null {
  if (state === "no_session" || card === "no_card") return "paid_e_transfer";
  return card === "card_on_file" ? "stripe" : null;
}

// This owner-only row receives the same financially scoped facts as its status badge.
// Method choice is an intention. The modal re-reads eligibility after completion.
export function DashboardCheckoutEntry({
  appointmentId,
  startsAt,
  status,
  paymentState,
  cardOnFile,
  visitLabel,
  buttonClassName,
  children,
}: {
  appointmentId: string;
  startsAt: string;
  status: "confirmed" | "completed";
  paymentState: AppointmentPaymentState;
  cardOnFile?: CardOnFileStatus | null;
  children: ReactNode;
  visitLabel?: string;
  buttonClassName?: string;
}) {
  const [method, setMethod] = useState<CheckoutMethod | null>(null);
  const [open, setOpen] = useState(false);
  const [feeDraft, setFeeDraft] = useState<CheckoutFeeDraft | undefined>();
  const [currency, setCurrency] = useState<PaymentCurrency | null>(null);
  const [loadingQuote, setLoadingQuote] = useState(false);
  // HON-11: the props are a snapshot from page load. Opening the dialog re-reads them; a failed read keeps the snapshot.
  const [fresh, setFresh] = useState<{ paymentState: AppointmentPaymentState; cardOnFile: CardOnFileStatus | null } | null>(null);
  const quoteRequest = useRef(0);
  const methodChosen = useRef(false);
  // The request id whose read is in flight: a stale read (closed, reopened) never blocks or clears the current one.
  const readInFlight = useRef<number | null>(null);
  const unavailableNow = useRef(false);
  const [announce, setAnnounce] = useState(false);
  // The dialog is open (set on open, cleared on cancel or completion). It drives the re-read while Stripe is unavailable.
  const [dialogOpen, setDialogOpen] = useState(false);
  // Mirrors methodChosen for rendering: an unchosen default is not passed to the payment review.
  const [chosen, setChosen] = useState(false);
  const newPayment = isNewPayment(paymentState);
  // Only a fresh answer that is still a new payment replaces the snapshot; anything else (paid elsewhere, unavailable) keeps it.
  const live = fresh && isNewPayment(fresh.paymentState) ? fresh : { paymentState, cardOnFile };
  const existingOutcome = paymentState === "settled_owing" || paymentState === "refunded_full";
  const stripeUnavailable = unavailableReason(live.paymentState, live.cardOnFile);
  unavailableNow.current = Boolean(stripeUnavailable);

  const readFresh = useCallback((request: number) => {
    if (readInFlight.current === request) return Promise.resolve();
    readInFlight.current = request;
    return getDashboardCheckoutStateAction(appointmentId).then(state => {
      if (request !== quoteRequest.current || !state || !isNewPayment(state.paymentState)) return;
      setFresh(state);
      // An unchosen default that flips to Stripe is announced; an owner's own choice is not touched.
      if (!methodChosen.current && unavailableNow.current && !unavailableReason(state.paymentState, state.cardOnFile)) setAnnounce(true);
      // An unchosen default follows the fresh facts. A Stripe choice made earlier is dropped when the fresh read
      // makes Stripe unavailable (no chart, no card, status unverified); the owner's other choices stand.
      setMethod(prev => !methodChosen.current || (prev === "stripe" && unavailableReason(state.paymentState, state.cardOnFile))
        ? defaultMethod(state.paymentState, state.cardOnFile)
        : prev);
    }).catch(() => {
      // The state already shown stays in force when the fresh read fails.
    }).finally(() => { if (readInFlight.current === request) readInFlight.current = null; });
  }, [appointmentId]);

  // Charted or card added from another device while this dialog stays open: re-read without a reload or reopen.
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
    setCurrency(null);
    setLoadingQuote(newPayment);
    setFresh(null);
    methodChosen.current = false;
    setChosen(false);
    readInFlight.current = null;
    setAnnounce(false);
    setDialogOpen(true);
    if (newPayment) {
      void readFresh(request);
      getDashboardCheckoutQuoteAction(appointmentId).then(quote => {
        if (request !== quoteRequest.current || !quote) return;
        setFeeDraft(createCheckoutFeeDraft(quote.referenceCents));
        setCurrency(quote.currency);
      }).catch(() => {
        // Finishing treatment is still available when pricing cannot be read.
      }).finally(() => {
        if (request === quoteRequest.current) setLoadingQuote(false);
      });
    }
    if (!newPayment) {
      setMethod(null);
    } else {
      setMethod(defaultMethod(paymentState, cardOnFile));
    }
  }

  const finalCents = feeDraft ? checkoutDraftAmount(feeDraft.finalFee) : null;
  const confirmationCents = feeDraft && isReceivedMethod(method)
    ? checkoutDraftAmount(feeDraft.received ?? feeDraft.finalFee)
    : finalCents;
  const freeVisit = feeDraft?.referenceCents === 0;
  const reviewCard = method === "stripe" && !freeVisit && finalCents !== 0;
  const confirmLabel = method === "waived" || finalCents === 0
    ? "Confirm fee waiver"
    : method === "still_owes" ? "Record amount owed"
    : confirmationCents === null ? "Confirm payment" : `Confirm payment · ${formatMoney(confirmationCents, currency)}`;

  return (
    <>
      {(status === "completed" || !newPayment) && children}
      {status === "confirmed" && (
        <MarkAppointmentCompleteControl
          appointmentId={appointmentId}
          startsAt={startsAt}
          buttonClassName={buttonClassName}
          checkout={newPayment || existingOutcome ? {
            visitLabel,
            confirmLabel: reviewCard ? "Finish visit and review card charge" : undefined,
            onOpen: openCheckout,
            onCancel: () => { ++quoteRequest.current; setDialogOpen(false); },
            onCompleted: () => {
              ++quoteRequest.current;
              setDialogOpen(false);
              setOpen(!freeVisit);
            },
            choices: newPayment ? busy => freeVisit ? (
              <p role="status" className="mt-3 text-sm font-medium">No payment due</p>
            ) : (
              <div className="mt-4">
                {feeDraft ? (
                  <CheckoutFeeFields draft={feeDraft} currency={currency} onChange={setFeeDraft}
                    showReceived={isReceivedMethod(method) && finalCents !== 0} disabled={busy} />
                ) : (
                  <p role="status" className="mb-3 text-xs text-neutral-600 dark:text-neutral-400">
                    {loadingQuote ? "Loading visit fee…" : "No fee could be confirmed for this visit, so nothing is treated as free. Check the fee before you finish the visit."}
                  </p>
                )}
                <p role="status" className="mb-2 text-xs text-neutral-600 dark:text-neutral-400">
                  {announce && !stripeUnavailable && !chosen ? "Stripe is now available for this visit." : null}
                </p>
                <CheckoutMethodPicker
                  method={method}
                  onSelect={m => { methodChosen.current = true; setChosen(true); setMethod(m); }}
                  isOwner
                  disabled={busy}
                  stripeUnavailable={stripeUnavailable}
                />
                {!reviewCard && <button
                  type="button"
                  disabled
                  className="mt-4 min-h-[44px] cursor-not-allowed rounded-md border border-neutral-300 px-4 text-sm opacity-60 dark:border-neutral-700"
                >
                  {confirmLabel}
                </button>}
              </div>
            ) : undefined,
          } : undefined}
        />
      )}
      {open && (
        <QuickCheckoutModal
          appointmentId={appointmentId}
          open
          // An unchosen default never pins the e-transfer default on a visit that is now eligible: the review then prefers Stripe, from its own fresh facts.
          initialMethod={!chosen && method === "paid_e_transfer" && !stripeUnavailable ? "stripe" : method ?? undefined}
          initialFeeDraft={feeDraft}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
