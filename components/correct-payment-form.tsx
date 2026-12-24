"use client";

import { useRef, useState } from "react";
import { correctPaymentAction } from "@/app/(app)/visit-payment-actions";
import { GuardedButton } from "@/components/guarded-button";
import { BALANCE_OWING_LABEL } from "@/lib/billing/part-paid";
import { formatMoney } from "@/lib/billing/payment-jurisdiction";
import {
  correctionFingerprint, idDisposition, methodLabel, parseDollarsToCents, settleSubmission, submissionFor,
  type CorrectablePayment, type ExternalMethod, type Submissions, type VisitCurrency,
} from "@/lib/billing/visit-payments-core";

const REASON_HELP = "No client or personal details.";
const btn = "inline-flex min-h-[44px] items-center justify-center rounded-md px-4 text-sm font-medium disabled:opacity-50";
const primary = `${btn} bg-neutral-900 text-white hover:bg-neutral-800 dark:bg-neutral-100 dark:text-neutral-900`;
const secondary = `${btn} border border-neutral-300 hover:bg-neutral-50 dark:border-neutral-700 dark:hover:bg-neutral-800`;
const input = "mt-1 block min-h-[44px] w-full rounded-md border border-neutral-300 bg-white px-3 text-base dark:border-neutral-700 dark:bg-neutral-900";

export function CorrectForm(props: {
  payments: CorrectablePayment[]; country?: "CA" | "US" | null; fmt: (c: number) => string; busy: boolean; owedCents: number | null; pendingCents?: number; blocked: string | null;
  onSubmit: (v: { paymentId: string; amount: string; method: ExternalMethod; never: boolean; reason: string }) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState("");
  const [amount, setAmount] = useState<string | null>(null);
  const [how, setHow] = useState<ExternalMethod | null>(null);
  const [never, setNever] = useState(false);
  const [reason, setReason] = useState("");
  const payment = props.payments.find((p) => p.id === picked) ?? props.payments[0];
  const method = how ?? payment.method;
  const typed = amount ?? (payment.amountCents / 100).toFixed(2);
  const cents = never ? 0 : parseDollarsToCents(typed);
  const change = cents === null ? null : payment.amountCents - cents;
  // Constraint: null owedCents means the visit's fee is not recorded, so there is no balance to show or to pass.
  const after = change === null || props.owedCents === null ? null : props.owedCents + change;
  const waiting = after !== null && after >= 0 && change !== null && change < 0 && after < (props.pendingCents ?? 0);
  const same = change === 0 && method === payment.method;
  const reset = () => { setAmount(null); setHow(null); setNever(false); setReason(""); };
  const methods: [ExternalMethod, string][] = [["paid_cash", "Cash"], ...(props.country === "US" ? [] : [["paid_e_transfer", "E-transfer"] as [ExternalMethod, string]]), ["paid_other_external", "Transfer or other"]];
  return (
    <div>
      <button type="button" className={secondary} aria-expanded={open} onClick={() => setOpen((o) => !o)}>Correct payment</button>
      {open && (
        <div className="mt-3 flex flex-col gap-3" data-testid="split-correct-form">
          <p className="text-sm text-neutral-600 dark:text-neutral-400">For a cash or transfer payment that was typed wrong. A card payment can only be refunded.</p>
          {props.blocked ? <p role="status" className="text-sm" data-testid="split-correct-blocked">{props.blocked}</p> : (<>
            <label className="text-sm font-medium">Payment to correct
              <select className={input} value={payment.id} onChange={(e) => { setPicked(e.target.value); reset(); }}>
                {props.payments.map((p) => <option key={p.id} value={p.id}>{p.label}, {props.fmt(p.amountCents)}</option>)}
              </select>
            </label>
            {!never && (<>
              <label className="text-sm font-medium">Amount the client really paid
                <input inputMode="decimal" autoComplete="off" className={input} value={typed} onChange={(e) => setAmount(e.target.value)} />
              </label>
              <label className="text-sm font-medium">How it was paid
                <select className={input} value={method} onChange={(e) => setHow(e.target.value as ExternalMethod)}>
                  {methods.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
                </select>
              </label>
            </>)}
            <label className="flex min-h-[44px] items-center gap-2 text-sm">
              <input type="checkbox" checked={never} onChange={(e) => setNever(e.target.checked)} />This payment never happened, or was entered twice
            </label>
            <label className="text-sm font-medium">Reason
              <input className={input} value={reason} maxLength={500} aria-describedby="split-correct-reason-help" onChange={(e) => setReason(e.target.value)} />
              <span id="split-correct-reason-help" className="mt-1 block text-xs font-normal text-neutral-600 dark:text-neutral-400">{REASON_HELP}</span>
            </label>
            {after !== null && !same && (after < 0
              ? <p role="alert" className="text-sm text-red-700 dark:text-red-400">That would count more than this visit costs.</p>
              : waiting ? <p role="alert" className="text-sm">A transfer of {props.fmt(props.pendingCents ?? 0)} is waiting. Confirm or cancel it first.</p>
              : <p role="status" className="text-sm font-medium tabular-nums" data-testid="split-correct-effect">{BALANCE_OWING_LABEL} becomes {props.fmt(after)}. The old record stays in the payment history.</p>)}
            <GuardedButton className={primary} busy={props.busy} data-testid="split-correct-save" disabled={cents === null || same || (after !== null && after < 0) || waiting || reason.trim() === ""}
              words={never ? `Remove the ${props.fmt(payment.amountCents)} payment` : cents === null ? "Correct payment" : `Correct payment to ${props.fmt(cents)}`}
              onClick={() => void props.onSubmit({ paymentId: payment.id, amount: typed, method, never, reason: reason.trim() }).then((done) => { if (done) { reset(); setOpen(false); } })} />
          </>)}
        </div>
      )}
    </div>
  );
}

// A visit recorded as paid with no later payment: its one record can be corrected from the settled card.
export function CorrectSettledPayment(props: { appointmentId: string; settledId: string; method: ExternalMethod; amountCents: number; owedCents: number | null; currency: VisitCurrency; onCorrected: () => void | Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const subs = useRef<Submissions>({});
  return (
    <div className="mt-3 border-t border-neutral-200 pt-3 text-sm dark:border-neutral-800" data-testid="settled-correct">
      <CorrectForm payments={[{ id: props.settledId, method: props.method, label: methodLabel(props.method), amountCents: props.amountCents }]}
        country={props.currency === "usd" ? "US" : "CA"} fmt={(c) => formatMoney(c, props.currency)} busy={busy} owedCents={props.owedCents} blocked={null}
        onSubmit={async (v) => {
          const fp = correctionFingerprint({ paymentId: v.paymentId, cents: v.never ? 0 : parseDollarsToCents(v.amount), method: v.method, reason: v.reason });
          const sub = submissionFor(subs.current, fp, () => crypto.randomUUID());
          subs.current = sub.next;
          const f = new FormData();
          for (const [k, x] of Object.entries({ appointment_id: props.appointmentId, payment_id: v.paymentId, amount_dollars: v.amount, method: v.method, reason: v.reason, submission_id: sub.id, ...(v.never ? { never_happened: "true" } : {}) })) f.set(k, x);
          setBusy(true);
          setProblem(null);
          try {
            const r = await correctPaymentAction(f);
            if (idDisposition(r) === "release") subs.current = settleSubmission(subs.current, fp);
            if (!r.ok) { setProblem(r.note.message); return false; }
            await props.onCorrected();
            return true;
          } catch {
            setProblem("We could not tell if that was saved. Reload the page and check before trying again.");
            return false;
          } finally { setBusy(false); }
        }} />
      {problem && <p role="alert" className="mt-2 text-red-700 dark:text-red-400">{problem}</p>}
    </div>
  );
}
