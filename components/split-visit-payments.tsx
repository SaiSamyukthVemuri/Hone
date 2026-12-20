"use client";

import { CheckoutTaxRows } from "@/components/checkout-tax-rows";
import { Fragment, useCallback, useEffect, useReducer, useRef, useState } from "react";
import { BALANCE_DUE_LABEL, moneyRows, refundStatusLabel, visitMoneySummary } from "@/lib/billing/visit-money";
import { formatMoney } from "@/lib/billing/payment-jurisdiction";
import { PendingLink } from "@/components/pending-link";
import { receiptViewHref } from "@/lib/billing/receipt-view-href";
import {
  canStartCharge, cardReduce, CHECKING_PAYMENT_STATUS, historyLines, historyStatusText, methodLabel, parseDollarsToCents, showCheckingStatus,
  TEST_EXCLUDED_NOTE, unresolvedCardAttempt, chargeFingerprint, refundFingerprint, submissionFor, settleSubmission, idDisposition, awaitRefund, awaitFromAnswer, settleFromLedger, releaseRefund, bindAttempt, releaseCardAttempt, type Awaiting, type AttemptBindings, reconcileRefundSelection, refundSendable, refundChoice, defaultRefundPayer, needsReconciliation, REOPEN_CONFIRMED, type ReversalPayer, type Submissions, type CardPhase, type ExternalMethod, type VisitCurrency,
} from "@/lib/billing/visit-payments-core";
import { formatPriceReduction, priceReductionBreakdown, type BillTax } from "@/lib/billing/tax/refund-breakdown";
import {
  confirmTransferAction, sendSplitCardReceiptAction, prepareSplitCardPaymentAction, refundCardPaymentAction, recordExternalPaymentAction, refundExternalPaymentAction, runSplitCardPaymentAction,
  voidTransferAction, cancelSplitCardAttemptAction, recheckCardRefundAction, resolveRefundReviewAction, markRefundReviewedAction, decideReversalAction, type SplitActionResult, type SplitState,
} from "@/app/(app)/visit-payment-actions";

const REASON_HELP = "No client or personal details.";

const btn = "inline-flex min-h-[44px] items-center justify-center rounded-md px-4 text-sm font-medium disabled:opacity-50";
const primary = `${btn} bg-neutral-900 text-white hover:bg-neutral-800 dark:bg-neutral-100 dark:text-neutral-900`;
const secondary = `${btn} border border-neutral-300 hover:bg-neutral-50 dark:border-neutral-700 dark:hover:bg-neutral-800`;
const input = "mt-1 block min-h-[44px] w-full rounded-md border border-neutral-300 bg-white px-3 text-base dark:border-neutral-700 dark:bg-neutral-900";
const POLL_MS = 3000;
const POLL_MAX = 40;

type Tender = "card" | ExternalMethod;

export type SplitVisitPaymentsProps = {
  appointmentId: string;
  currency: VisitCurrency;
  country?: "CA" | "US" | null;
  state: SplitState;
  collectionEnabled?: boolean;
  clientId?: string | null;
  onChanged: (next: SplitState | null) => void;
};

export function SplitVisitPayments({ appointmentId, currency, country, state, onChanged, collectionEnabled = true, clientId = null }: SplitVisitPaymentsProps) {
  const { ledger, balance } = state;
  const [tender, setTender] = useState<Tender>("card");
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState<{ tone: string; message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const subsRef = useRef<Submissions>({});
  const subFor = (fp: string) => { const r = submissionFor(subsRef.current, fp, () => crypto.randomUUID()); subsRef.current = r.next; return r.id; };
  const settleSub = (fp: string) => { subsRef.current = settleSubmission(subsRef.current, fp); };
  const boundRef = useRef<AttemptBindings>({});
  const releaseAttempt = (attemptId: string) => { const r = releaseCardAttempt(subsRef.current, boundRef.current, attemptId); subsRef.current = r.subs; boundRef.current = r.bound; };
  const awaitingRef = useRef<Awaiting>([]);
  const pendingRefundIds = ledger.refunds.filter((r) => r.status === "pending_stripe").map((r) => r.id).sort().join(",");
  useEffect(() => {
    const r = settleFromLedger(subsRef.current, awaitingRef.current, pendingRefundIds ? pendingRefundIds.split(",") : []);
    subsRef.current = r.subs; awaitingRef.current = r.awaiting;
  }, [pendingRefundIds]);
  const [phase, dispatch] = useReducer(cardReduce, { phase: "idle" } as CardPhase);
  const pollRef = useRef(0);
  const fmt = (c: number) => formatMoney(c, currency);
  const ownCollectable = balance?.collectableCents ?? 0;
  const cardCollectable = balance?.cardCollectableCents ?? 0;
  const collectable = tender === "card" ? cardCollectable : ownCollectable;

  useEffect(() => { setAmount((a) => (a === "" && collectable > 0 ? (collectable / 100).toFixed(2) : a)); }, [collectable]);

  const apply = useCallback((r: SplitActionResult & { checking?: boolean; refundId?: string | null }, fp?: string) => {
    setNote(r.note);
    if (r.state) onChanged(r.state);
    if (idDisposition(r) === "release") { if (fp) settleSub(fp); if (r.ok) setAmount(""); }
    else if (fp) awaitingRef.current = awaitFromAnswer(awaitingRef.current, fp, r);
  }, [onChanged]);

  const form = (extra: Record<string, string>) => {
    const f = new FormData();
    f.set("appointment_id", appointmentId);
    for (const [k, v] of Object.entries(extra)) f.set(k, v);
    return f;
  };

  const runCard = useCallback(async (attemptId: string) => {
    let tries = 0;
    const gen = ++pollRef.current;
    const attempt = async (): Promise<void> => {
      if (gen !== pollRef.current) return;
      try {
        const out = await runSplitCardPaymentAction(form({ attempt_id: attemptId }));
        if (gen !== pollRef.current) return;
        if (out.state) onChanged(out.state);
        if (out.outcome === "succeeded") { dispatch({ type: "result", outcome: "succeeded", attemptId }); setNote({ tone: "ok", message: "Card payment received." }); releaseAttempt(attemptId); setAmount(""); return; }
        if (out.outcome === "failed") { dispatch({ type: "result", outcome: "failed", text: out.message, attemptId }); setNote({ tone: "blocked", message: out.message }); releaseAttempt(attemptId); return; }
        dispatch({ type: "result", outcome: "unknown", attemptId });
      } catch {
        if (gen === pollRef.current) dispatch({ type: "lost_response", attemptId });
      }
      tries += 1;
      if (tries < POLL_MAX) await new Promise<void>((res) => setTimeout(res, POLL_MS)).then(attempt);
    };
    await attempt();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appointmentId, onChanged]);

  const checkingRef = useRef<string | null>(null);
  useEffect(() => () => { pollRef.current += 1; checkingRef.current = null; }, []);
  const pendingId = unresolvedCardAttempt(ledger);
  useEffect(() => {
    if (pendingId) {
      if (checkingRef.current === pendingId) return;
      checkingRef.current = pendingId;
      dispatch({ type: "restore", attemptId: pendingId });
      void runCard(pendingId);
      return;
    }
    const was = checkingRef.current;
    if (was) {
      checkingRef.current = null;
      const c = ledger.cards.find((x) => x.id === was);
      if (c && (c.status === "succeeded" || c.status === "failed" || c.status === "cancelled")) releaseAttempt(was);
      if (c && (c.status === "succeeded" || c.status === "failed" || c.status === "cancelled")) dispatch({ type: "ledger_settled", attemptId: was, status: c.status === "succeeded" ? "succeeded" : "failed" });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingId]);

  async function chargeCard() {
    if (!canStartCharge(phase)) return;
    dispatch({ type: "submit" });
    setBusy(true);
    const fp = chargeFingerprint({ tender: "card", cents, currency });
    try {
      const prep = await prepareSplitCardPaymentAction(form({ amount_dollars: amount, submission_id: subFor(fp), expected_currency: currency }));
      if (!prep.ok) {
        if (idDisposition(prep) === "release") settleSub(fp);
        dispatch({ type: "prepare_refused", text: prep.note.message });
        setNote(prep.note);
        if (prep.state) onChanged(prep.state);
        return;
      }
      dispatch({ type: "prepared", attemptId: prep.attemptId });
      boundRef.current = bindAttempt(boundRef.current, prep.attemptId, fp);
      await runCard(prep.attemptId);
    } catch {
      dispatch({ type: "prepare_refused", text: "That did not go through and nothing was charged. Check your connection and try again." });
      setNote({ tone: "blocked", message: "That did not go through and nothing was charged. Check your connection and try again." });
    } finally {
      setBusy(false);
    }
  }

  async function recordExternal() {
    setBusy(true);
    try {
      const fp = chargeFingerprint({ tender, cents, currency });
      apply(await recordExternalPaymentAction(form({ method: tender, amount_dollars: amount, submission_id: subFor(fp) })), fp);
    } catch {
      setNote({ tone: "blocked", message: "That did not go through. Reload the page and check before trying again." });
    } finally {
      setBusy(false);
    }
  }

  const cents = parseDollarsToCents(amount);
  const unknown = showCheckingStatus(phase);
  const transfers = ledger.externals.filter((e) => e.state === "pending_confirmation");
  const stillRefundable = (match: (r: (typeof ledger.refunds)[number]) => boolean, total: number) =>
    total - ledger.refunds.filter((r) => r.status !== "failed" && match(r)).reduce((n, r) => n + r.amountCents, 0);
  const refundable = [
    ...ledger.cards.filter((c) => c.status === "succeeded" && !(ledger.cardAssumesLive === true && c.test === true)).map((c) => ({ key: `card:${c.id}`, label: "Card", cents: stillRefundable((r) => r.attemptId === c.id, c.amountCents), id: c.id, card: true, method: "card" })),
    ...ledger.externals.filter((e) => e.state === "confirmed").map((e) => ({ key: `ext:${e.id}`, label: methodLabel(e.method), cents: stillRefundable((r) => r.externalPaymentId === e.id, e.amountCents), id: e.id, card: false, method: e.method as string })),
  ].filter((r) => r.cents > 0 && !ledger.reviewOpen);
  const tenderLabel = tender === "card" ? "Charge card" : tender === "paid_cash" ? "Record cash received" : "Record transfer";
  const submitLabel = cents ? `${tenderLabel} ${fmt(cents)}` : tenderLabel;

  const summary = visitMoneySummary(ledger);
  const money = moneyRows(summary);
  const refundStatus = refundStatusLabel(summary);
  return (
    <section aria-labelledby="split-title" data-testid="split-visit-payments" className="flex flex-col gap-4">
      <h3 id="split-title" className="text-base font-semibold">Payments for this visit</h3>

      {balance && (
        <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-base" data-testid="split-balance">
          {ledger.bill?.tax && (
            <CheckoutTaxRows totalCents={balance.totalCents} taxCents={ledger.bill.tax.liveTaxCents}
              label={ledger.bill.tax.label} currency={currency} />
          )}
          <dt>Bill total</dt><dd className="text-right font-medium">{fmt(balance.totalCents)}</dd>
          {money.rows.map((r) => (<Fragment key={r.key}><dt data-testid={`money-${r.key}-label`}>{r.label}</dt><dd className="text-right font-medium" data-testid={`money-${r.key}`}>{fmt(r.cents)}</dd></Fragment>))}
          <dt className="font-semibold">{BALANCE_DUE_LABEL}</dt>
          <dd className="text-right text-lg font-semibold" data-testid="split-collectable">{fmt(balance.owedCents)}</dd>
        </dl>
      )}
      {balance && refundStatus ? <p className="text-sm text-neutral-600 dark:text-neutral-400" data-testid="money-refund-status">{refundStatus}</p> : null}
      {balance && money.notFinalNote && (
        <p role="status" data-testid="money-not-final" className="text-sm text-neutral-600 dark:text-neutral-400">{money.notFinalNote}</p>
      )}
      {balance && balance.pendingCents > 0 && (
        <p className="text-sm text-neutral-600 dark:text-neutral-400">
          {fmt(balance.pendingCents)} is awaiting confirmation (a pending transfer). It stays in Balance due until you confirm it.
        </p>
      )}

      {note && (
        <p role={note.tone === "blocked" ? "alert" : "status"} data-testid="split-note"
           className={note.tone === "blocked" ? "text-sm text-red-700 dark:text-red-400" : "text-sm text-neutral-800 dark:text-neutral-200"}>
          {note.message}
        </p>
      )}

      {unknown && (
        <div role="status" aria-live="polite" data-testid="split-checking" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-700 dark:bg-amber-950">
          <p className="font-semibold">{CHECKING_PAYMENT_STATUS}</p>
          <p className="mt-1">We have not heard back about this card payment yet. Please wait: nothing will be charged twice.</p>
          {phase.phase === "unknown" && (
            <button type="button" className={`${secondary} mt-2`} onClick={() => void runCard(phase.attemptId)}>Check payment status again</button>
          )}
        </div>
      )}

      {(ledger.reviews ?? []).map((rv) => (
        <div key={rv.id} role="status" data-testid="split-review" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-700 dark:bg-amber-950">
          <p className="font-semibold">A refund of {fmt(rv.amountCents)} was made in your Stripe dashboard</p>
          <p className="mt-1">
            {rv.settled
              ? "Confirm it to count it on this visit. Until then this visit is not marked as settled and refunds for that payment are paused."
              : "Stripe has not finished this refund yet. Until it does, this visit is not marked as settled and refunds for that payment are paused."}
          </p>
          {rv.settled && (
            <button type="button" className={`${secondary} mt-2`} disabled={busy} data-testid="split-review-confirm"
              onClick={async () => { setBusy(true); try { apply(await resolveRefundReviewAction(form({ review_id: rv.id }))); } finally { setBusy(false); } }}>
              Confirm this refund
            </button>
          )}
        </div>
      ))}

      {ledger.refunds.filter(needsReconciliation).map((r) => (
        <ReturnedToReconcile key={`reconcile-${r.id}`} refund={r} fmt={fmt} busy={busy}
          onDecide={async (decision, confirmed) => { setBusy(true); try { apply(await decideReversalAction(form({ refund_id: r.id, decision, confirm_reopen: confirmed ? REOPEN_CONFIRMED : "" }))); } finally { setBusy(false); } }} />
      ))}

      {transfers.map((t) => (
        <PendingTransfer key={t.id} id={t.id} label={methodLabel(t.method)} amount={fmt(t.amountCents)} busy={busy}
          onConfirm={async () => { setBusy(true); try { apply(await confirmTransferAction(form({ payment_id: t.id }))); } finally { setBusy(false); } }}
          onVoid={async (reason) => { setBusy(true); try { apply(await voidTransferAction(form({ payment_id: t.id, reason }))); } finally { setBusy(false); } }} />
      ))}

      {clientId && ledger.cards.filter((c) => c.status === "succeeded").map((c) => (
        <PendingLink key={`view-${c.id}`} href={receiptViewHref(clientId, c.id)} className={secondary} data-testid="split-view-receipt">
          View receipt for {fmt(c.amountCents)} card payment
        </PendingLink>
      ))}

      {ledger.cards.filter((c) => c.status === "succeeded" && !c.receiptSent).map((c) => (
        <button key={c.id} type="button" className={secondary} disabled={busy}
          onClick={async () => { setBusy(true); try { apply(await sendSplitCardReceiptAction(form({ attempt_id: c.id }))); } finally { setBusy(false); } }}>
          Send receipt for {fmt(c.amountCents)} card payment
        </button>
      ))}

      <ul className="flex flex-col divide-y divide-neutral-200 dark:divide-neutral-800" aria-label="Payment history" data-testid="split-history">
        {historyLines(ledger).map((l) => (
          <li key={l.key} className="flex items-baseline justify-between gap-3 py-2 text-sm">
            <span>{l.label}<span className="ml-2 text-neutral-500">{historyStatusText(l)}</span>{l.test && <span className="mt-0.5 block text-xs text-neutral-500" data-testid="split-test-note">{TEST_EXCLUDED_NOTE}</span>}</span>
            <span className="flex items-baseline gap-3">
              {l.status === "not_sent" && !unknown && (
                <button type="button" className="text-sm underline" disabled={busy} data-testid="split-cancel-attempt"
                  onClick={async () => { setBusy(true); try { const aid = l.key.slice(5); const cr = await cancelSplitCardAttemptAction(form({ attempt_id: aid })); apply(cr); if (cr.ok) releaseAttempt(aid); } finally { setBusy(false); } }}>
                  Cancel this card payment
                </button>
              )}
              {l.status === "refund_needs_review" && (
                <button type="button" className="text-sm underline" disabled={busy} data-testid="split-mark-reviewed"
                  onClick={async () => { setBusy(true); try { apply(await markRefundReviewedAction(form({ refund_id: l.key.slice(7) }))); } finally { setBusy(false); } }}>
                  Mark reviewed
                </button>
              )}
              {l.status === "refund_in_progress" && (
                <button type="button" className="text-sm underline" disabled={busy} data-testid="split-recheck-refund"
                  onClick={async () => { setBusy(true); try { const rid = l.key.slice(7); const rr = await recheckCardRefundAction(form({ refund_id: rid })); apply(rr); if (!rr.checking) { const x = releaseRefund(subsRef.current, awaitingRef.current, rid); subsRef.current = x.subs; awaitingRef.current = x.awaiting; } } finally { setBusy(false); } }}>
                  Check refund status
                </button>
              )}
              <span className="font-medium">{l.direction === "out" ? "−" : ""}{fmt(l.amountCents)}</span>
            </span>
          </li>
        ))}
        {historyLines(ledger).length === 0 && (
          <li className="py-2 text-sm text-neutral-500">No payments yet.</li>
        )}
      </ul>

      {!unknown && collectionEnabled && (ownCollectable > 0 || cardCollectable > 0) && (
        <fieldset className="flex flex-col gap-3" disabled={busy}>
          <legend className="text-sm font-semibold">Add a payment</legend>
          <div role="radiogroup" aria-label="How was it paid?" className="flex flex-wrap gap-2">
            {([["card", "Card"], ["paid_cash", "Cash"], [country === "US" ? "paid_other_external" : "paid_e_transfer", country === "US" ? "Transfer or other" : "E-transfer"]] as [Tender, string][]).map(([v, label]) => (
              <label key={v} className={`${secondary} cursor-pointer ${tender === v ? "ring-2 ring-neutral-900 dark:ring-neutral-100" : ""}`}>
                <input type="radio" name="tender" className="sr-only" checked={tender === v} onChange={() => setTender(v)} />{label}
              </label>
            ))}
          </div>
          <label className="text-sm font-medium">
            Amount ({currency.toUpperCase()})
            <input inputMode="decimal" autoComplete="off" className={input} value={amount} onChange={(e) => setAmount(e.target.value)} aria-describedby="split-amount-help" />
          </label>
          <p id="split-amount-help" className="text-sm text-neutral-600 dark:text-neutral-400">Up to {fmt(collectable)} can be collected now.</p>
          <button type="button" className={primary} disabled={cents === null || cents > collectable || busy}
            onClick={() => (tender === "card" ? void chargeCard() : void recordExternal())}>
            {submitLabel}
          </button>
          {tender !== "card" && tender !== "paid_cash" && (
            <p className="text-sm text-neutral-600 dark:text-neutral-400">A transfer is not counted as received until you confirm it. Its amount is reserved meanwhile.</p>
          )}
        </fieldset>
      )}

      {refundable.length > 0 && !unknown && collectionEnabled && (
        <RefundForm received={refundable} fmt={fmt} busy={busy} balanceDueCents={balance ? balance.owedCents : null} billTax={ledger.bill?.tax ?? null}
          onSubmit={async (v) => {
            setBusy(true);
            const fp = refundFingerprint({ paymentId: v.paymentId, cents: parseDollarsToCents(v.amount), kind: v.kind, reason: v.reason });
            const sid = subFor(fp);
            let done = false;
            try {
              if (v.card) {
                const r = await refundCardPaymentAction(form({ attempt_id: v.paymentId, amount_dollars: v.amount, kind: v.kind, reason: v.reason, submission_id: sid, ...payerFields(v) }));
                apply(r, fp); done = r.ok && idDisposition(r) === "release";
                if (r.checking && r.code !== "reversal_undecided") setNote({ tone: "info", message: "Checking refund status" });
              } else {
                const r = await refundExternalPaymentAction(form({ payment_id: v.paymentId, amount_dollars: v.amount, kind: v.kind, reason: v.reason, submission_id: sid, ...payerFields(v) }));
                apply(r, fp); done = r.ok && idDisposition(r) === "release";
              }
            } catch {
              setNote({ tone: "blocked", message: "Checking refund status. Do not refund again yet; reload and check this payment's history." });
            } finally { setBusy(false); }
            return done;
          }} />
      )}
    </section>
  );
}

function PendingTransfer(props: { id: string; label: string; amount: string; busy: boolean; onConfirm: () => Promise<void>; onVoid: (reason: string) => Promise<void> }) {
  const [voiding, setVoiding] = useState(false);
  const [reason, setReason] = useState("");
  return (
    <div className="rounded-md border border-neutral-300 p-3 dark:border-neutral-700" data-testid="split-pending-transfer">
      <p className="text-sm font-medium">{props.label} of {props.amount} is waiting for confirmation</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className={primary} disabled={props.busy} onClick={() => void props.onConfirm()}>Confirm {props.amount} transfer received</button>
        <button type="button" className={secondary} disabled={props.busy} onClick={() => setVoiding((v) => !v)}>Cancel this transfer</button>
      </div>
      {voiding && (
        <div className="mt-3 flex flex-col gap-2">
          <label className="text-sm font-medium">Reason for cancelling the transfer
            <input className={input} value={reason} maxLength={500} aria-describedby="split-void-reason-help" onChange={(e) => setReason(e.target.value)} />
            <span id="split-void-reason-help" className="mt-1 block text-xs font-normal text-neutral-600 dark:text-neutral-400">{REASON_HELP}</span>
          </label>
          <button type="button" className={secondary} disabled={props.busy || reason.trim() === ""} onClick={() => void props.onVoid(reason.trim())}>
            Cancel {props.amount} transfer and release the amount
          </button>
        </div>
      )}
    </div>
  );
}

const payerFields = (v: { kind: string; payer: ReversalPayer; reopenConfirmed: boolean }): Record<string, string> =>
  v.kind === "payment_reversal" ? { payer: v.payer, confirm_reopen: v.payer === "client" && v.reopenConfirmed ? REOPEN_CONFIRMED : "" } : {};

export const reconcileHeading = (amount: string, decision: string | undefined) =>
  decision === "paid_by_insurer" ? `${amount} returned to an insurer: not in the client's balance` : `${amount} returned, payer not recorded: not in the client's balance`;

// Security: owner only; money returned to an insurer or unknown payer is never shown to the client.
function ReturnedToReconcile(props: { refund: { id: string; amountCents: number; reversalDecision?: string }; fmt: (c: number) => string; busy: boolean;
  onDecide: (decision: "client_owes" | "client_does_not_owe" | "paid_by_insurer", confirmed: boolean) => void }) {
  const [confirmed, setConfirmed] = useState(false);
  const amount = props.fmt(props.refund.amountCents);
  return (
    <div role="status" data-testid="split-reconcile" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-700 dark:bg-amber-950">
      <p className="font-semibold">{reconcileHeading(amount, props.refund.reversalDecision)}</p>
      <p className="mt-1">Returned money to reconcile. It is not shown to the client or collected until you decide who owes it.</p>
      <label className="mt-2 flex items-start gap-2">
        <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
        <span>{reopenConfirmCopy(amount)}</span>
      </label>
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className={secondary} disabled={props.busy || !confirmed} data-testid="split-reconcile-client-owes" onClick={() => props.onDecide("client_owes", confirmed)}>The client owes it</button>
        <button type="button" className={secondary} disabled={props.busy} data-testid="split-reconcile-not-client" onClick={() => props.onDecide("client_does_not_owe", false)}>The client does not owe it</button>
        {props.refund.reversalDecision === "payer_unknown" && (
          <button type="button" className={secondary} disabled={props.busy} data-testid="split-reconcile-insurer" onClick={() => props.onDecide("paid_by_insurer", false)}>An insurer paid it</button>
        )}
      </div>
    </div>
  );
}

export const reopenConfirmCopy = (amount: string) => `I confirm the client will owe ${amount} again for this visit once the refund succeeds.`;

export const PAYER_OPTIONS: ReadonlyArray<[ReversalPayer, string]> = [
  ["unknown", "Not sure. Decide later: the client's balance does not change."],
  ["client", "The client. The client owes it again once the refund succeeds."],
  ["insurer", "An insurer. The client's balance does not change; decide later."],
];

export function refundEffectCopy(v: { kind: "price_reduction" | "payment_reversal"; payer?: ReversalPayer; amount: string; card: boolean; method: string; balanceDue: string | null; settled: boolean }): string {
  const payer = v.kind === "payment_reversal" ? (v.payer ?? "unknown") : "client";
  const to = payer === "insurer" ? "the insurer" : payer === "unknown" ? "the payer" : "the client";
  const where = v.card ? "to the card" : `back to ${to} (${v.method.toLowerCase()})`;
  const verb = v.kind === "price_reduction" ? `Reduce the bill by ${v.amount} and refund ${v.amount}` : `Refund ${v.amount}`;
  if (v.kind === "payment_reversal" && payer === "client") return `${verb} ${where}. Once the refund succeeds, the client owes ${v.amount} again for this visit.`;
  if (v.kind === "payment_reversal") return `${verb} ${where}. The client's balance does not change. ${v.amount} waits under Returned money to reconcile until you decide who owes it.`;
  const tail = v.balanceDue === null ? "" : v.settled ? ` The visit stays paid: ${BALANCE_DUE_LABEL} stays ${v.balanceDue}.` : ` ${BALANCE_DUE_LABEL} stays ${v.balanceDue}.`;
  return `${verb} ${where}.${tail}`;
}

export function taxedRefundLine(
  kind: "price_reduction" | "payment_reversal", cents: number | null, tax: BillTax | null, fmt: (c: number) => string,
): { text: string; blocked: boolean } | null {
  if (!tax || !cents) return null;
  const name = tax.label ?? "tax";
  if (kind === "payment_reversal") {
    return { text: `The price stays ${fmt(tax.liveTotalCents)}, including ${fmt(tax.liveTaxCents)} ${name}. No tax is reversed.`, blocked: false };
  }
  const b = priceReductionBreakdown(tax, cents);
  if (!b) return { text: `A price reduction can be at most ${fmt(tax.liveTotalCents)}, the bill including ${name}.`, blocked: true };
  return { text: formatPriceReduction(b, tax.label, fmt), blocked: false };
}

function RefundForm(props: {
  received: { key: string; label: string; cents: number; id: string; card: boolean; method: string }[]; fmt: (c: number) => string; busy: boolean; balanceDueCents: number | null;
  onSubmit: (v: { paymentId: string; amount: string; kind: "price_reduction" | "payment_reversal"; payer: ReversalPayer; reopenConfirmed: boolean; reason: string; card: boolean }) => Promise<boolean>;
  billTax?: BillTax | null;
}) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState(props.received[0]?.id ?? "");
  const paymentId = reconcileRefundSelection(picked, props.received);
  const selected = props.received.find((r) => r.id === paymentId);
  const [amount, setAmount] = useState("");
  const [kind, setKind] = useState<"price_reduction" | "payment_reversal" | null>(null);
  const recordedPayer = defaultRefundPayer(selected?.method ?? "");
  const [payer, setPayer] = useState<ReversalPayer>(recordedPayer);
  const [reopenConfirmed, setReopenConfirmed] = useState(false);
  const [reason, setReason] = useState("");
  if (props.received.length === 0) return null;
  const cents = parseDollarsToCents(amount);
  const taxLine = kind ? taxedRefundLine(kind, cents, props.billTax ?? null, props.fmt) : null;
  return (
    <div>
      <button type="button" className={secondary} aria-expanded={open} onClick={() => setOpen((o) => !o)}>Refund or reduce a payment</button>
      {open && (
        <div className="mt-3 flex flex-col gap-3" data-testid="split-refund-form">
          <label className="text-sm font-medium">Payment to refund
            <select className={input} value={paymentId} onChange={(e) => { setPicked(e.target.value); setPayer(defaultRefundPayer(props.received.find((r) => r.id === e.target.value)?.method ?? "")); setReopenConfirmed(false); }}>
              {props.received.map((r) => <option key={r.key} value={r.id}>{r.label}, up to {props.fmt(r.cents)} refundable</option>)}
            </select>
          </label>
          <fieldset className="flex flex-col gap-2">
            <legend className="text-sm font-medium">What is this refund?</legend>
            <label className="flex items-start gap-2 text-sm"><input type="radio" name="refund-kind" checked={kind === "payment_reversal"} onChange={() => { setKind("payment_reversal"); setReopenConfirmed(false); }} />
              <span><b>Return the payment.</b> The bill stays the same. Who owes the amount returned depends on who paid it.</span></label>
            <label className="flex items-start gap-2 text-sm"><input type="radio" name="refund-kind" checked={kind === "price_reduction"} onChange={() => { setKind("price_reduction"); setReopenConfirmed(false); }} />
              <span><b>Reduce the price.</b> The bill goes down by this amount; the balance due is unchanged.</span></label>
          </fieldset>
          <label className="text-sm font-medium">Refund amount
            <input inputMode="decimal" autoComplete="off" className={input} value={amount} onChange={(e) => setAmount(e.target.value)} />
          </label>
          <label className="text-sm font-medium">Reason
            <input className={input} value={reason} maxLength={500} aria-describedby="split-refund-reason-help" onChange={(e) => setReason(e.target.value)} />
            <span id="split-refund-reason-help" className="mt-1 block text-xs font-normal text-neutral-600 dark:text-neutral-400">{REASON_HELP}</span>
          </label>
          {kind === "payment_reversal" && (
            <fieldset className="flex flex-col gap-2" data-testid="split-refund-payer">
              <legend className="text-sm font-medium">Who paid the money you are returning?</legend>
              {PAYER_OPTIONS.map(([v, label]) => (
                <label key={v} className="flex items-start gap-2 text-sm"><input type="radio" name="refund-payer" value={v} checked={payer === v} onChange={() => { setPayer(v); setReopenConfirmed(false); }} />
                  <span>{label}</span></label>
              ))}
            </fieldset>
          )}
          {kind === "payment_reversal" && payer === "client" && (
            <label className="flex items-start gap-2 text-sm" data-testid="split-refund-reopen-confirm">
              <input type="checkbox" checked={reopenConfirmed} onChange={(e) => setReopenConfirmed(e.target.checked)} />
              <span>{reopenConfirmCopy(cents ? props.fmt(cents) : "the amount returned")}</span>
            </label>
          )}
          {cents && kind ? <p className="text-sm font-medium" role="status" data-testid="split-refund-effect">{refundEffectCopy({ kind, payer, amount: props.fmt(cents), card: selected?.card ?? false, method: selected?.label ?? "", balanceDue: props.balanceDueCents === null ? null : props.fmt(props.balanceDueCents), settled: props.balanceDueCents === 0 })}</p> : null}
          {taxLine ? <p className="text-sm" role="status" data-testid="split-refund-tax-breakdown">{taxLine.text}</p> : null}
          <button type="button" className={primary} disabled={props.busy || !refundSendable(selected, cents, reason) || !refundChoice(kind, payer, reopenConfirmed ? REOPEN_CONFIRMED : null) || taxLine?.blocked === true}
            onClick={() => { if (kind) void props.onSubmit({ paymentId, amount, kind, payer, reopenConfirmed, reason: reason.trim(), card: selected?.card ?? false }).then((done) => { if (done) { setAmount(""); setReason(""); setPayer(recordedPayer); setReopenConfirmed(false); } }); }}>
            {cents && kind ? `Record ${props.fmt(cents)} ${kind === "price_reduction" ? "price reduction" : "refund"}` : "Record refund"}
          </button>
        </div>
      )}
    </div>
  );
}
