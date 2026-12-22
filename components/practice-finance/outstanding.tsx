"use client";

import { useMemo, useState } from "react";

import { PendingContainerLink, PendingLink } from "@/components/pending-link";
import { FOCUS_RING, INTERACTIVE_ROW, cx } from "@/components/ui/control-base";
import { Explain } from "@/components/ui/explain";
import { SuccessState } from "@/components/ui/feedback-state";
import { StatusPill } from "@/components/ui/status-pill";
import { money, shortDate } from "@/lib/practice-finance/format";
import { owedByClient, owedTotal, withPayments, type Outstanding, type OwedVisit } from "@/lib/practice-finance/outstanding";
import type { RevenueBook } from "@/lib/practice-finance/revenue";

import { Notice } from "./bits";
import { visitCount } from "./service-value";

const FIRST = 5;
const TEXT_BUTTON = cx("inline-flex min-h-[44px] cursor-pointer items-center self-start rounded-sm text-sm underline underline-offset-4 pointer-fine:min-h-8", FOCUS_RING);

function mix(visits: readonly OwedVisit[]): string {
  const part = visits.filter((v) => (v.paidCents ?? 0) > 0).length;
  const unknown = visits.filter((v) => v.paidCents === null).length;
  const unpaid = visits.length - part - unknown;
  return [unpaid > 0 && `${unpaid} unpaid`, part > 0 && `${part} part paid`, unknown > 0 && `${unknown} where the paid amount isn't loaded`].filter(Boolean).join(", ");
}

function OwedVisitRow({ v, currency }: { v: OwedVisit; currency: string }) {
  const paid = v.paidCents ?? 0;
  return (
    <li>
      <PendingContainerLink href={`/calendar/${v.appointmentId}`} prefetch={false} className={cx("flex min-h-11 items-center justify-between gap-3 px-4 py-2 pl-9 text-sm", INTERACTIVE_ROW)}>
        <span className="flex min-w-0 flex-col"><span>{shortDate(v.date)}</span>{paid > 0 ? <span className="text-xs text-fg-muted">{money(paid, currency)} paid so far</span> : null}</span>
        <span className="flex shrink-0 items-center gap-2">{v.paidCents === null ? null : <StatusPill tone={paid > 0 ? "warning" : "neutral"}>{paid > 0 ? "Part paid" : "Unpaid"}</StatusPill>}<span className="tabular-nums">{money(v.owedCents, currency)}</span></span>
      </PendingContainerLink>
    </li>
  );
}

function NotAllChecked({ owed, nothing }: { owed: Outstanding; nothing: boolean }) {
  const so = nothing ? "so money may still be owed" : "so more may be owed";
  if (!owed.limit) return <Notice tone="warning">Some finished visits could not be checked, {so}.</Notice>;
  return <Notice tone="warning">This list checks your {owed.limit.checked.toLocaleString("en-US")} most recent finished visits, back to {shortDate(owed.limit.since)}. Older visits are not checked, {so}.</Notice>;
}

export function outstandingReach(owed: Outstanding): string {
  return owed.complete ? "All dates" : owed.limit ? `Back to ${shortDate(owed.limit.since)}` : "Not every visit";
}

export function OutstandingBalances({ owed, revenue, currency }: { owed: Outstanding; revenue: RevenueBook; currency: string }) {
  const visits = useMemo(() => withPayments(owed.visits, revenue), [owed.visits, revenue]);
  const clients = useMemo(() => owedByClient(visits), [visits]);
  const [open, setOpen] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const nothing = visits.length === 0;
  return (
    <div className="flex flex-col gap-3">
      {nothing && owed.complete && owed.unchecked === 0 ? <SuccessState title="No unpaid visits" description="No completed visit has a balance left to pay." /> : (
        <div>
          <span className="block text-xs text-fg-muted">Total outstanding</span>
          <strong className="text-2xl font-semibold tabular-nums tracking-tight">{nothing ? "Not known" : `${owed.complete ? "" : "At least "}${money(owedTotal(visits), currency)}`}</strong>
          {nothing ? null : <span className="block text-xs text-fg-muted">{visitCount(visits.length)}: {mix(visits)}</span>}
        </div>
      )}
      {owed.complete ? null : <NotAllChecked owed={owed} nothing={nothing} />}
      {owed.unchecked > 0 ? <Notice tone="warning">The balance of {visitCount(owed.unchecked)} could not be worked out, so {owed.unchecked === 1 ? "it is" : "they are"} not in this total.</Notice> : null}
      {clients.length > 0 ? (
        <ul className="flex flex-col overflow-hidden rounded-lg border border-line">
          {(all ? clients : clients.slice(0, FIRST)).map((c) => {
            const isOpen = open === c.clientId;
            return (
              <li key={c.clientId} className="border-t border-line first:border-t-0">
                <button type="button" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : c.clientId)} className={cx("flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 px-4 py-2 text-left text-sm", INTERACTIVE_ROW)}>
                  <span className="flex min-w-0 items-center gap-2">
                    <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={cx("size-3 shrink-0 text-fg-muted hone-transition-ui", isOpen && "rotate-90")}><path d="m6 3 5 5-5 5" /></svg>
                    <span className="min-w-0"><span className="block truncate font-medium">{c.client}</span><span className="block text-xs text-fg-muted">{visitCount(c.visits.length)}</span></span>
                  </span>
                  <b className="font-medium tabular-nums">{money(c.owedCents, currency)}</b>
                </button>
                {isOpen ? <ul className="border-t border-line bg-surface-sunken/50">{c.visits.map((v) => <OwedVisitRow key={v.appointmentId} v={v} currency={currency} />)}</ul> : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {clients.length > FIRST ? <button type="button" onClick={() => setAll(!all)} className={TEXT_BUTTON}>{all ? "Show fewer" : `Show all ${clients.length} clients`}</button> : null}
    </div>
  );
}

export function OutstandingNote({ href }: { href: string | null }) {
  return (
    <>
      {href ? <PendingLink href={href} className={TEXT_BUTTON}>See balances still owed</PendingLink> : null}
      <Explain summary="Why aren't unpaid balances counted?">
        Books counts money received. Money owed is listed separately so it is never counted twice. This list does not follow the dates chosen above.
        A balance includes the tax recorded at the visit. When no fee was recorded, it uses the client&apos;s current price before tax.
        A visit paid by card without a bill is treated as paid here, even when the payment was less than the price. What is left on it shows under Not collected yet in How the numbers fit together.
      </Explain>
    </>
  );
}
