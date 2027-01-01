"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { StatusPill } from "@/components/ui/status-pill";
import type { InvoicePage, InvoiceRow } from "@/lib/subscriptions/billing-overview";
import { subscriptionMoney } from "@/lib/subscriptions/plans";
import { loadOlderInvoices } from "./actions";

const statuses = {
  paid: ["Paid", "success"], open: ["Open", "warning"],
  void: ["Void", "neutral"], uncollectible: ["Uncollectible", "neutral"],
} as const;
const linkStyle = "inline-flex min-h-11 items-center text-sm font-medium underline decoration-line-strong underline-offset-4 hover:decoration-current";

function Amount({ row }: { row: InvoiceRow }) {
  if (!Number.isSafeInteger(row.total) || !/^[a-z]{3}$/.test(row.currency)) return <span>Amount unavailable</span>;
  const money = (cents: number) => subscriptionMoney(cents, row.currency);
  return <>
    <span className="block text-fg">{money(row.total)}</span>
    {Number.isSafeInteger(row.tax) && row.tax > 0 && <span className="block text-xs text-fg-muted">{money(row.total - row.tax)} plus {money(row.tax)} tax</span>}
    {row.balanceApplied !== undefined && <span className="block text-xs text-fg-muted">
      {row.balanceApplied > 0 ? "Account credit used: " : "Earlier balance: "}{money(Math.abs(row.balanceApplied))}
    </span>}
    {row.amountPaid !== undefined && row.amountPaid !== row.total &&
      <span className="block text-xs text-fg-muted">Amount paid: {money(row.amountPaid)}</span>}
    {row.refunded === null && <span className="block text-xs text-fg-muted">Refund status unavailable</span>}
    {typeof row.refunded === "number" && row.refunded > 0 && <span className="block text-xs text-fg-muted">{money(row.refunded)} refunded</span>}
    {row.credited === null && <span className="block text-xs text-fg-muted">Credit note details unavailable</span>}
    {row.credited !== null && Number.isSafeInteger(row.credited) && row.credited > 0 && <span className="block text-xs text-fg-muted">
      {money(row.credited)} in credit notes
      {row.postPaymentNote !== false && typeof row.refunded === "number" && row.refunded > 0 &&
        <span className="block">Credit notes may include the refund shown.</span>}
    </span>}
  </>;
}

export function InvoiceHistory({ initial, studioId, timezone }: {
  initial: InvoicePage; studioId: string; timezone: string;
}) {
  const [older, setOlder] = useState<InvoicePage & { loaded: ReadonlySet<string> }>({
    rows: [], next: initial.next, loaded: new Set<string>(),
  });
  const existing = new Set(initial.rows.map(row => row.id));
  const rows = [...initial.rows, ...older.rows.filter(row => !existing.has(row.id))];
  const [error, setError] = useState(false);
  const [pending, startTransition] = useTransition();
  function more() {
    const cursor = older.next;
    if (!cursor || pending) return;
    setError(false);
    startTransition(async () => {
      const result = await loadOlderInvoices(studioId, cursor).catch(() => null);
      // Constraint: a page can contain only drafts, so remember cursors even when it adds no rows.
      if (!result || (result.next !== null && (result.next === cursor || older.loaded.has(result.next) ||
        rows.some(row => row.id === result.next)))) {
        setError(true);
        return;
      }
      setOlder(previous => {
        if (previous.next !== cursor) return previous;
        const ids = new Set(previous.rows.map(row => row.id));
        return {
          next: result.next,
          rows: [...previous.rows, ...result.rows.filter(row => !ids.has(row.id))],
          loaded: new Set(previous.loaded).add(cursor),
        };
      });
    });
  }
  const formatter = new Intl.DateTimeFormat("en-US", { timeZone: timezone, dateStyle: "medium" });
  return <div>
    {rows.length > 0 ? <div className="overflow-hidden rounded-xl border border-line">
      <table aria-label="Subscription invoices" className="w-full border-collapse text-left text-sm">
        <thead className="bg-surface-sunken text-xs text-fg-muted">
          <tr><th scope="col" className="px-2.5 py-3 font-medium sm:px-4">Date<span className="sm:hidden"> / total</span></th>
            <th scope="col" className="hidden px-4 py-3 text-right font-medium sm:table-cell">Total</th>
            <th scope="col" className="px-1 py-3 font-medium sm:px-4">Status</th>
            <th scope="col" className="px-2.5 py-3 text-right font-medium sm:px-4">Actions</th></tr>
        </thead>
        <tbody className="divide-y divide-line">{rows.map(row => {
          const [label, tone] = row.status === "paid" && row.refunded && row.refunded === row.amountPaid
            ? ["Refunded", "neutral"] as const : statuses[row.status];
          const date = formatter.format(row.date * 1000);
          return <tr key={row.id}>
            <td className="px-2.5 py-3 sm:px-4"><time dateTime={new Date(row.date * 1000).toISOString()}>{date}</time>
              <div className="mt-1 tabular-nums sm:hidden"><Amount row={row} /></div></td>
            <td className="hidden px-4 py-3 text-right tabular-nums sm:table-cell"><Amount row={row} /></td>
            <td className="px-1 py-3 sm:px-4"><StatusPill tone={tone}>{label}</StatusPill></td>
            <td className="px-2.5 py-1 text-right sm:px-4"><div className="flex flex-wrap justify-end gap-x-3">
              {row.hosted && (row.payable || !row.pdf) && <a className={linkStyle} href={row.hosted} aria-label={(row.payable ? "Pay invoice" : "View invoice") + " for " + date}>{row.payable ? "Pay invoice" : "View invoice"}</a>}
              {row.pdf && <a className={linkStyle} href={row.pdf} aria-label={"Download invoice PDF for " + date}>Download PDF</a>}
              {!row.hosted && !row.pdf && <span aria-label="No document available">—</span>}
            </div></td>
          </tr>;
        })}</tbody>
      </table>
    </div> : <p className="py-3 text-sm text-fg-muted">{older.next ? "No finalized invoices on this page." : "No invoices yet."}</p>}
    {older.next && <div className="mt-4 text-center">
      <Button size="sm" onClick={more} pending={pending} busyLabel="Loading invoices…">Load more</Button>
    </div>}
    {error && <p role="alert" className="mt-2 text-center text-sm">We couldn’t load older invoices. Try again.</p>}
  </div>;
}
