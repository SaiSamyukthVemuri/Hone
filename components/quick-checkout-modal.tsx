"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useDialogKeyboard } from "@/components/use-dialog-keyboard";
import Link from "next/link";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { splitBillFeeFields, type CheckoutFeeDraft } from "@/components/checkout-fee-fields";
import type { CheckoutMethod } from "@/components/checkout-method-picker";
import { SessionPaymentPrepareCard, type ReceiptHrefFor } from "@/components/session-payment-prepare-card";
import { AppointmentSettlementControls } from "@/components/appointment-settlement-controls";
import {
  prepareSessionPaymentChargeAction,
  executeSessionPaymentChargeAction,
  sendPaymentChargeReceiptAction,
  refundPaymentChargeAttemptAction,
  cancelReadySessionPaymentAction,
} from "@/app/(app)/clients/[id]/sessions/[sessionId]/payment-actions";
import {
  getQuickCheckoutContextAction,
  openCheckoutChartAction,
  type QuickCheckoutContextResult,
} from "@/app/(app)/quick-checkout-actions";
import { InsuredVisitNote } from "@/components/insured-visit-note";
import { SplitVisitPayments } from "@/components/split-visit-payments";
import { ChargeAgainOffer } from "@/components/charge-again-offer";
import { splitOfferFor } from "@/lib/billing/charge-again";
import {
  getSplitStateAction, startSplitBillAction, type SplitState,
} from "@/app/(app)/visit-payment-actions";

export function staffReceiptHrefFor(ctx: { isOwner: boolean; clientId: string }): ReceiptHrefFor | undefined {
  if (!ctx.isOwner || !ctx.clientId) return undefined;
  const client = encodeURIComponent(ctx.clientId);
  return (payment) => `/clients/${client}/receipts/${encodeURIComponent(payment.attemptId)}`;
}

export function QuickCheckoutModal({
  appointmentId,
  open,
  onClose,
  initialMethod,
  initialFeeDraft,
  stayOnPage = false,
  receiptHrefFor,
  notice,
  onAnswered,
}: {
  notice?: string;
  onAnswered?: () => void;
  receiptHrefFor?: ReceiptHrefFor;
  appointmentId: string;
  open: boolean;
  onClose: () => void;
  initialMethod?: CheckoutMethod;
  initialFeeDraft?: CheckoutFeeDraft;
  stayOnPage?: boolean;
}) {
  const [ctx, setCtx] = useState<QuickCheckoutContextResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [split, setSplit] = useState<Awaited<ReturnType<typeof getSplitStateAction>> | null>(null);
  const [splitNote, setSplitNote] = useState<string | null>(null);
  const [waiverSelected, setWaiverSelected] = useState(false);
  const titleId = useId();
  const descId = useId();
  const { panelRef, initialFocusRef: closeRef } = useDialogKeyboard<HTMLDivElement, HTMLButtonElement>({
    open,
    busy: false,
    onClose,
  });

  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  }, [open]);
  const requestSeq = useRef(0);
  const feeDraftRef = useRef<CheckoutFeeDraft | undefined>(undefined);

  const fetchContext = useCallback(
    (opts?: { silent?: boolean }) => {
      const silent = opts?.silent ?? false;
      const seq = ++requestSeq.current;
      if (!silent) {
        setLoading(true);
        setLoadError(null);
        setCtx(null);
      }
      return Promise.all([
        getQuickCheckoutContextAction(appointmentId),
        getSplitStateAction(appointmentId).catch(() => ({ enabled: false, state: null as SplitState | null, insurance: "unreadable" as const })),
      ])
        .then(([result, splitResult]) => {
          if (seq !== requestSeq.current || !openRef.current) return;
          setCtx(result);
          setSplit(splitResult);
          if (!silent) setLoadError(null);
        })
        .catch(() => {
          if (seq !== requestSeq.current || !openRef.current) return;
          if (!silent) {
            setLoadError(
              "Could not load checkout.",
            );
          }
        })
        .finally(() => {
          if (!silent && seq === requestSeq.current) setLoading(false);
        });
    },
    [appointmentId],
  );

  useEffect(() => {
    if (!open) return;
    void fetchContext();
  }, [open, fetchContext]);

  const withRefresh = useCallback(
    <T extends { ok: boolean }>(
        action: (fd: FormData) => Promise<T>,
      ): ((fd: FormData) => Promise<T>) =>
      async (fd: FormData) => {
        const result = await action(fd);
        if (result.ok) void fetchContext({ silent: true });
        return result;
      },
    [fetchContext],
  );

  const refetchAfterSettlement = useCallback(
    () => fetchContext({ silent: true }).then(onAnswered),
    [fetchContext, onAnswered],
  );
  const withAnswer = <T extends { ok: boolean }>(action: (fd: FormData) => Promise<T>) => async (fd: FormData) => {
    const result = await action(fd);
    if (result.ok) onAnswered?.();
    return result;
  };

  const [chartPending, setChartPending] = useState(false);
  const [chartNote, setChartNote] = useState<string | null>(null);
  const chartRequested = useRef(false);
  useEffect(() => {
    if (!open) { chartRequested.current = false; setChartNote(null); setWaiverSelected(false); }
  }, [open]);
  const openChartAndReview = useCallback((retry = false) => {
    if (chartRequested.current && !retry) return;
    chartRequested.current = true;
    setChartPending(true);
    setChartNote(null);
    openCheckoutChartAction(appointmentId)
      .then((r) => {
        if (!openRef.current) return;
        if (r.ok) return fetchContext();
        setChartNote(r.reason);
      })
      .catch(() => {
        if (openRef.current) setChartNote("The card charge could not be opened. Refresh and try again.");
      })
      .finally(() => setChartPending(false));
  }, [appointmentId, fetchContext]);
  const cardNeedsChart = !loading && ctx?.ok === false && ctx.noChart === true && ctx.isOwner
    && !!ctx.settlement?.canRecord && (ctx.settlement.quotedAmountCents ?? 0) > 0
    && (!ctx.settlement.settledMethod || ctx.settlement.settledMethod === "still_owes");
  useEffect(() => {
    if (cardNeedsChart && initialMethod === "stripe") openChartAndReview();
  }, [cardNeedsChart, initialMethod, openChartAndReview]);

  if (!open) return null;

  const splitBill = split?.state?.ledger.bill ?? null;
  const splitActive = !loading && !!splitBill && !!split?.state;
  const splitOffer = loading || !ctx || waiverSelected ? null : splitOfferFor({
    splitEnabled: !!split?.enabled,
    billed: !!splitBill,
    canRecord: !!ctx.settlement?.canRecord,
    settled: !!ctx.settlement?.settledMethod,
    quotedAmountCents: ctx.settlement?.quotedAmountCents ?? null,
    attempts: "eligibility" in ctx ? ctx.eligibility.existingAttempts : null,
  });
  const insurance = split?.insurance ?? null;
  const insured = insurance !== null && insurance !== "unreadable";
  const settledInFull = !!ctx?.settlement?.settledMethod && ctx.settlement.settledMethod !== "still_owes";
  const cardTaken = !!ctx && "eligibility" in ctx && ctx.eligibility.existingAttempts.some((a) => ["pending_stripe", "succeeded"].includes(a.status));
  const unverified = insurance === "unreadable" && !settledInFull && !cardTaken;
  const partButton = splitOffer !== "split" ? null : (
    <>
      <button
        type="button"
        className="mt-2 inline-flex min-h-[44px] items-center justify-center rounded-md border border-neutral-300 px-4 text-sm font-medium hover:bg-neutral-50 dark:border-neutral-700 dark:hover:bg-neutral-800"
        onClick={() => {
          const fee = splitBillFeeFields(feeDraftRef.current ?? initialFeeDraft, ctx?.settlement?.quotedAmountCents ?? 0);
          if (!fee.ok) { setSplitNote(fee.message); return; }
          const f = new FormData();
          f.set("appointment_id", appointmentId);
          for (const [k, v] of Object.entries(fee.fields)) f.set(k, v);
          void startSplitBillAction(f).then((r) => {
            setSplitNote(r.ok ? null : r.note.message);
            if (r.state) setSplit((prev) => ({ ...prev, enabled: true, state: r.state }));
          }).catch(() => setSplitNote("That did not go through. Reload the page and try again."));
        }}
      >
        {insured ? "Take the client's part" : "Split this payment"}
      </button>
      {splitNote && <p role="alert" className="mt-2 text-sm text-red-700 dark:text-red-400">{splitNote}</p>}
    </>
  );
  const chartHref = ctx?.ok === false && ctx.clientId && ctx.settlement?.canRecord
    && ctx.settlement.quotedAmountCents !== null && ctx.settlement.quotedAmountCents > 0
    && (!ctx.settlement.settledMethod || ctx.settlement.settledMethod === "still_owes")
    ? `/clients/${ctx.clientId}/sessions/new?appointment_id=${encodeURIComponent(ctx.settlement.appointmentId)}`
    : null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        data-testid="quick-checkout-modal"
        className="flex max-h-[92vh] w-full max-w-md flex-col overflow-y-auto rounded-t-2xl bg-white p-5 shadow-xl dark:bg-neutral-950 sm:rounded-2xl"
      >
        <div className="flex items-start justify-between gap-3">
          <h2 id={titleId} className="text-lg font-semibold">
            Checkout
          </h2>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            data-testid="quick-checkout-close"
            aria-label="Close checkout"
            className="-m-2 flex h-11 w-11 items-center justify-center rounded-md text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800"
          >
            ✕
          </button>
        </div>

        <p id={descId} className="sr-only">
          Take payment for this appointment. Charting is not affected; you can
          close this and finish charting later.
        </p>

        {notice && <p className="mt-4 text-sm text-red-700 dark:text-red-400">{notice}</p>}

        {(loading || chartPending) && (
          <p
            className="mt-4 text-sm text-neutral-500"
            role="status"
            aria-live="polite"
          >
            Loading checkout…
          </p>
        )}

        {loadError && (
          <p className="mt-4 text-sm text-red-700 dark:text-red-400" role="alert">
            {loadError}
          </p>
        )}

        {insurance && !loading && !splitActive && !settledInFull && !cardTaken && (
          <InsuredVisitNote insurance={insurance} currency={ctx?.settlement?.currency ?? null} className="mt-3" onRetry={() => void fetchContext()}>{partButton}</InsuredVisitNote>
        )}

        {!loading && !chartPending && !splitActive && !unverified && ctx && ctx.ok === false && (
          <div className="mt-4 flex flex-col gap-3" data-testid="quick-checkout-ineligible">

            {ctx.settlement?.canRecord && (ctx.settlement.quotedAmountCents !== 0 || ctx.settlement.settledMethod) && (
              <AppointmentSettlementControls
                initialFeeDraft={initialFeeDraft}
                startEmpty={insurance !== null}
                onWaiverSelected={setWaiverSelected}
                onDraftObserved={(d) => { feeDraftRef.current = d; }}
                initialMethod={initialMethod}
                currency={ctx.settlement.currency ?? null}
                stripeUnavailable={ctx.settlement.quotedAmountCents === 0 ? undefined : "A linked treatment session is needed to charge a card."}
                appointmentId={ctx.settlement.appointmentId}
                isOwner={ctx.isOwner}
                settledMethod={ctx.settlement.settledMethod}
                settledId={ctx.settlement.settledId}
                settledAmountCents={ctx.settlement.settledAmountCents}
                settledQuotedCents={ctx.settlement.settledQuotedCents}
                settledSubtotalCents={ctx.settlement.settledSubtotalCents ?? null}
                settledFeeTax={ctx.settlement.settledFeeTax ?? null}
                settledOtherCurrency={ctx.settlement.settledOtherCurrency ?? false}
                saleTax={ctx.settlement.saleTax ?? null}
                defaultAmountCents={ctx.settlement.quotedAmountCents}
                onRecorded={refetchAfterSettlement}
              />
            )}
            {chartNote && <p role="alert" className="text-sm text-red-700 dark:text-red-400">{chartNote}</p>}
            {!waiverSelected && cardNeedsChart && ctx.cardChartOpenable && (
              <button type="button" onClick={() => openChartAndReview(true)}
                className="inline-flex min-h-[44px] items-center justify-center self-start rounded-md bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-800 dark:bg-white dark:text-neutral-900">
                Charge the saved card
              </button>
            )}
            <p className="text-sm text-neutral-700 dark:text-neutral-300">
              {ctx.settlement?.canRecord && ctx.settlement.quotedAmountCents === 0 && !ctx.settlement.settledMethod ? "No payment due for this visit." : ctx.reason}
            </p>
            {!stayOnPage && !waiverSelected && ctx.clientId && !ctx.retryable && (
              <Link
                href={chartHref ?? `/clients/${ctx.clientId}?tab=sessions`}
                className="inline-flex min-h-[44px] items-center justify-center rounded-md border border-neutral-300 px-4 text-sm font-medium hover:bg-neutral-50 dark:border-neutral-700 dark:hover:bg-neutral-900"
              >
                {chartHref ? "Open this appointment’s chart" : "Open the client’s sessions"}
              </Link>
            )}
          </div>
        )}

        {!loading && (loadError || (ctx?.ok === false && ctx.retryable)) && (
          <button type="button" onClick={() => void fetchContext()}
            className="mt-3 min-h-[44px] rounded-md border border-neutral-300 px-4 text-sm font-medium dark:border-neutral-700">
            Retry checkout
          </button>
        )}

        {!loading && ctx?.settlement && initialFeeDraft && ctx.settlement.quotedAmountCents !== initialFeeDraft.referenceCents && (
          <p role="status" className="mt-3 text-sm">The booked fee changed. Review the current fee before confirming.</p>
        )}
        {!loading && !splitActive && !unverified && ctx && ctx.ok === true && (
          <div className="mt-3 flex flex-col gap-3">
            <div className="text-xs text-neutral-500 dark:text-neutral-400">
              <span className="font-medium text-neutral-700 dark:text-neutral-200">
                {ctx.clientName}
              </span>
              {ctx.appointment.startsAt && (
                <>
                  {" · "}
                  <FormattedDateTime iso={ctx.appointment.startsAt} />
                </>
              )}
              {ctx.appointment.serviceName && <> · {ctx.appointment.serviceName}</>}
            </div>

            <SessionPaymentPrepareCard
              receiptHrefFor={receiptHrefFor ?? staffReceiptHrefFor(ctx)}
              initialFeeDraft={initialFeeDraft}
              insurance={insurance}
              onWaiverSelected={setWaiverSelected}
              onDraftObserved={(d) => { feeDraftRef.current = d; }}
              initialMethod={initialMethod}
              sessionId={ctx.sessionId}
              clientId={ctx.clientId}
              appointmentId={ctx.appointment.id}
              settledMethod={ctx.settlement.settledMethod}
              settledId={ctx.settlement.settledId}
              settledAmountCents={ctx.settlement.settledAmountCents}
                settledQuotedCents={ctx.settlement.settledQuotedCents}
              settledSubtotalCents={ctx.settlement.settledSubtotalCents ?? null}
              settledFeeTax={ctx.settlement.settledFeeTax ?? null}
              settledOtherCurrency={ctx.settlement.settledOtherCurrency ?? false}
              saleTax={ctx.settlement.saleTax ?? null}
              settlementQuotedAmountCents={ctx.settlement.quotedAmountCents}
              canRecordSettlement={ctx.settlement.canRecord}
              onSettlementRecorded={refetchAfterSettlement}
              eligibility={ctx.eligibility}
              amountResult={ctx.amountResult}
              isOwner={ctx.isOwner}
              prepareAction={withRefresh(prepareSessionPaymentChargeAction)}
              executeAction={withAnswer(withRefresh(executeSessionPaymentChargeAction))}
              sendReceiptAction={withRefresh(sendPaymentChargeReceiptAction)}
              refundAction={withRefresh(refundPaymentChargeAttemptAction)}
              cancelReadyAction={withRefresh(cancelReadySessionPaymentAction)}
            />

            <p className="border-t border-neutral-200 pt-3 text-xs text-neutral-500 dark:border-neutral-800 dark:text-neutral-400">
              Taking payment here does not finish charting. You can close this and
              finish charting later.
            </p>
          </div>
        )}

        {splitOffer === "charge_again" && ctx?.settlement && (
          <ChargeAgainOffer
            appointmentId={appointmentId}
            quotedCents={ctx.settlement.quotedAmountCents ?? 0}
            currency={ctx.settlement.currency ?? null}
            onStarted={(state) => setSplit((prev) => ({ ...prev, enabled: true, state }))}
          />
        )}

        {!insurance && partButton && (
          <div className="mt-3 border-t border-neutral-200 pt-3 dark:border-neutral-800" data-testid="split-offer">
            <p className="text-sm text-neutral-700 dark:text-neutral-300">Taking part of the payment now and the rest later?</p>
            {partButton}
          </div>
        )}

        {splitActive && split?.state && splitBill && (
          <div className="mt-3">
            <SplitVisitPayments
              appointmentId={appointmentId}
              currency={splitBill.currency}
              country={splitBill.currency === "usd" ? "US" : "CA"}
              state={split.state}
              collectionEnabled={!!split.enabled || !!splitBill.opening}
              insurance={split.insurance ?? null}
              onRetry={() => void fetchContext()}
              clientId={ctx?.clientId ?? null}
              onChanged={(next) => {
                onAnswered?.();
                setSplit((prev) => ({ ...prev, enabled: prev?.enabled ?? !splitBill.opening, state: next ?? prev?.state ?? null }));
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
}
