"use client";

import { useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { cx, CONTROL_MIN_TOUCH, FOCUS_RING } from "@/components/ui/control-base";
import { Explain } from "@/components/ui/explain";
import { categoryFor, type CategorySet } from "@/lib/practice-finance/categories";
import type { FeeOverlap, PracticeExpense } from "@/lib/practice-finance/expense";
import { money, monthLabel, shortDate } from "@/lib/practice-finance/format";
import { currencyLabel } from "@/lib/practice-finance/money-text";
import { handRecordedFees, uncheckedNote, type PeriodFees, type StripeFeeBook } from "@/lib/practice-finance/stripe-fees";

import type { FeesResult, PracticeFinanceApi } from "./api";
import { Notice } from "./bits";

const MONTHS_BACK = 36;
function firstMonths(todayLocal: string, chosen: string | null): string[] {
  const [y, m] = todayLocal.split("-").map(Number) as [number, number];
  const months = Array.from({ length: MONTHS_BACK }, (_, i) => new Date(Date.UTC(y, m - 1 - i, 1)).toISOString().slice(0, 10));
  return chosen && !months.includes(chosen) ? [...months, chosen] : months;
}

const many = (n: number, one: string, more: string) => `${n} ${n === 1 ? one : more}`;

export function StripeFeesCard({ api, book, fees, currency, categories, expenses, todayLocal, onFees, onExpenses }: {
  api: PracticeFinanceApi;
  book: StripeFeeBook;
  fees: PeriodFees | null;
  currency: string;
  categories: CategorySet;
  expenses: readonly PracticeExpense[];
  todayLocal: string;
  onFees: (book: StripeFeeBook) => void;
  onExpenses: (saved: PracticeExpense[]) => void;
}) {
  const [date, setDate] = useState(book.from ?? `${todayLocal.slice(0, 8)}01`);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const m = (cents: number) => money(cents, currency);
  const recorded = useMemo(() => (book.from ? handRecordedFees(book, { start: book.from, end: todayLocal }, currency, expenses, categories) : [])
    .sort((a, b) => Number(!!a.expense.stripeFeeOverlap) - Number(!!b.expense.stripeFeeOverlap) || b.expense.incurredOn.localeCompare(a.expense.incurredOn)), [book, todayLocal, currency, expenses, categories]);
  const open = recorded.filter((x) => !x.expense.stripeFeeOverlap);

  async function run(name: string, call: () => Promise<FeesResult>) {
    setBusy(name);
    setMessage(null);
    try {
      const r = await call();
      if (r.ok) onFees(r.fees);
      setMessage(r.message ?? null);
    } catch {
      setMessage("Couldn't confirm that. Refresh Books to see where it stands.");
    } finally {
      setBusy(null);
    }
  }
  async function answer(expense: PracticeExpense, value: FeeOverlap) {
    setBusy(expense.id);
    setMessage(null);
    try {
      const r = await api.answerFeeOverlap([expense.id], value);
      if (r.ok) onExpenses(r.updated); else setMessage(r.message);
    } catch {
      setMessage("Couldn't confirm that. Refresh Books to see where it stands.");
    } finally {
      setBusy(null);
    }
  }
  const paidEarlier = <p className="mt-1 text-sm text-fg-muted">If a client paid before the first month for a visit in or after it, that fee counts too. Check that it isn&apos;t also in a cost you typed for the earlier month.</p>;
  const testNote = book.testMode ? <p className="mt-1 text-sm text-fg-muted">Test payments are not counted.</p> : null;
  const dateField = (
    <label className="flex items-center gap-2 text-sm">
      First month
      <select value={date} onChange={(e) => setDate(e.target.value)} className={cx("rounded-md border border-line-strong bg-surface px-3 text-sm text-fg", CONTROL_MIN_TOUCH, FOCUS_RING)}>
        {firstMonths(todayLocal, book.from).map((first) => <option key={first} value={first}>{monthLabel(first.slice(0, 7))}</option>)}
      </select>
    </label>
  );

  if (!book.from) {
    return (
      <section aria-label="Stripe's own fees" className="flex flex-col gap-3 rounded-xl border border-line bg-surface p-4">
        <div>
          <h2 className="text-sm font-semibold">Use the fees Stripe recorded</h2>
          <p className="mt-1 text-sm text-fg-muted">Books can take each card payment&apos;s fee from Stripe, so you don&apos;t type it in. Anything before the first month you choose stays as it is.</p>
          {paidEarlier}
          {testNote}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {dateField}
          <Button variant="primary" pending={busy === "start"} busyLabel="Reading Stripe" disabled={!date || busy !== null} onClick={() => void run("start", () => api.setStripeFeesFrom(date))}>Use Stripe&apos;s fees</Button>
        </div>
        {message ? <div aria-live="polite"><Notice tone="warning">{message}</Notice></div> : null}
      </section>
    );
  }
  return (
    <section aria-label="Stripe's own fees" className="flex flex-col gap-3 rounded-xl border border-line bg-surface p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold">Fees from Stripe since {shortDate(book.from)}</h2>
          <p className="mt-1 text-sm text-fg-muted">{book.read.checkedAt && book.read.through ? `Read up to ${shortDate(book.read.through)}. Each fee is dated by its visit.` : "Stripe hasn't been read yet."}</p>
          {testNote}
        </div>
        <Button pending={busy === "check"} busyLabel="Reading Stripe" disabled={busy !== null} onClick={() => void run("check", () => api.checkStripeFees())}>Check Stripe now</Button>
      </div>
      <div aria-live="polite" className="flex flex-col gap-2 empty:hidden">
        {message ? <Notice tone="warning">{message}</Notice> : null}
        {book.read.failed ? <Notice tone="warning">The last read of Stripe didn&apos;t finish. The fees read before are still here.</Notice> : null}
        {!book.read.complete && book.read.checkedAt ? <Notice tone="warning">Stripe has been read only part of the way back, so some fees are still missing.</Notice> : null}
        {fees && fees.pendingCount > 0 ? <Notice tone="warning">{many(fees.pendingCount, "card payment is", "card payments are")} waiting for Stripe&apos;s fee ({m(fees.pendingCents)} in payments). The totals don&apos;t include {fees.pendingCount === 1 ? "that fee" : "those fees"} yet.</Notice> : null}
        {fees && fees.uncheckedCount > 0 ? <Notice tone="warning">{uncheckedNote(fees)} Press Check Stripe now, or wait for the daily check.</Notice> : null}
        {fees && fees.honeRetakenCents !== 0 ? <Notice tone="warning">A refund failed, so Stripe took {m(fees.honeRetakenCents)} of the Hone transaction fee again. It is in the totals.</Notice> : null}
        {fees && fees.unclearBackCents !== 0 ? <Notice tone="warning">Stripe gave back {m(fees.unclearBackCents)} in fees, but its record doesn&apos;t show which fee. It isn&apos;t in the totals. Compare it with your payments in Stripe.</Notice> : null}
        {fees && fees.unclearTakenCents !== 0 ? <Notice tone="warning">A refund failed and Stripe took {m(fees.unclearTakenCents)} of the Hone transaction fee again, but its record names no payment. It isn&apos;t in the totals. Compare it with your payments in Stripe.</Notice> : null}
      </div>

      {recorded.length > 0 ? (
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">{open.length > 0 ? `Is this already in Stripe's records? ${many(open.length, "cost", "costs")} to answer` : "Costs you recorded yourself"}</h3>
          <p className="text-xs text-fg-muted">You recorded these yourself, and they stay in Expenses. Books adds one only when you say it is a different cost, such as another card reader or website.</p>
          <ul className="flex flex-col rounded-lg border border-line">
            {recorded.map(({ expense: e, cents, about }) => (
              <li key={e.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-line px-3 py-2.5 first:border-t-0">
                <span className="min-w-0 flex-1 basis-48">
                  <span className="block truncate text-sm font-medium">{e.vendor ?? e.description ?? "Processing fee"}</span>
                  <span className="block text-xs text-fg-muted">{shortDate(e.incurredOn)} · {m(cents)} · {categoryFor(about === "hone" ? "platform_fees" : "processing_fees", categories).label} · {e.stripeFeeOverlap === "same" ? "not added, the fee in Stripe's records is counted" : e.stripeFeeOverlap === "separate" ? "added as its own cost" : "not added until you answer"}</span>
                </span>
                <span className="flex flex-wrap gap-2" role="group" aria-label={`${e.vendor ?? "Processing fee"}, ${shortDate(e.incurredOn)}`}>
                  {([["same", about === "hone" ? "Already in Hone's transaction fee" : "Already in Stripe's fees"], ["separate", "A different cost"]] as const).map(([value, label]) => (
                    <button key={value} type="button" aria-pressed={e.stripeFeeOverlap === value} disabled={busy !== null} onClick={() => void answer(e, value)}
                      className={cx("rounded-md border px-3 text-sm disabled:opacity-60", CONTROL_MIN_TOUCH, FOCUS_RING, e.stripeFeeOverlap === value ? "border-accent bg-accent text-on-accent" : "border-line-strong text-fg hover:bg-surface-sunken")}>{label}</button>
                  ))}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {fees && (fees.disputedCents !== 0 || fees.unmatchedCents !== 0 || fees.noFeeCount > 0 || fees.otherCurrency.length > 0) ? (
        <ul className="flex flex-col gap-1 text-sm text-fg-muted" aria-label="Not in the totals">
          {fees.disputedCents !== 0 ? <li>Held or lost in card disputes: {m(fees.disputedCents)}. Not taken off; the dispute fee is.</li> : null}
          {fees.unmatchedCents !== 0 ? <li>Other charges on this Stripe account: {m(fees.unmatchedCents)}. Not added, because they don&apos;t belong to a Hone visit.</li> : null}
          {fees.noFeeCount > 0 ? <li>{many(fees.noFeeCount, "payment shows", "payments show")} no fee in Stripe&apos;s record. Stripe may bill {fees.noFeeCount === 1 ? "it" : "them"} separately.</li> : null}
          {fees.otherCurrency.map((x) => <li key={x.currency}>Fees in {x.currency}: {currencyLabel(x.currency)}{(x.cents / 100).toFixed(2)}. Not converted and not added.</li>)}
        </ul>
      ) : null}

      <Explain summary="Change the first month, or stop">
        {paidEarlier}
        <span className="mt-2 flex flex-wrap items-center gap-3">
          {dateField}
          <Button size="sm" pending={busy === "start"} disabled={!date || date === book.from || busy !== null} onClick={() => void run("start", () => api.setStripeFeesFrom(date))}>Save first month</Button>
          <Button size="sm" variant="quiet" pending={busy === "stop"} disabled={busy !== null} onClick={() => void run("stop", () => api.setStripeFeesFrom(null))}>Stop using Stripe&apos;s fees</Button>
        </span>
      </Explain>
    </section>
  );
}
