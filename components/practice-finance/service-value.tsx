"use client";

import { useState } from "react";

import { INTERACTIVE_ROW, cx } from "@/components/ui/control-base";
import { DataDot } from "@/components/ui/data-dot";
import type { DataTone } from "@/components/ui/data-tone";
import { EmptyState } from "@/components/ui/empty-state";
import { Explain } from "@/components/ui/explain";
import { Progress } from "@/components/ui/progress";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Skeleton } from "@/components/ui/skeleton";
import type { ReportingPeriod } from "@/lib/booking/reporting-period";
import { money, rangeLabel } from "@/lib/practice-finance/format";
import { SERVICE_SCOPES, recordedValue, scopePeriod, serviceTotals, visitsIn, type ServiceBook, type ServiceVisit, type ValueGroup, type ValueSum } from "@/lib/practice-finance/service-book";

import { serviceLines, type OpenDrill } from "./visit-lines";

export const GROUP: Record<ValueGroup, { label: string; tone: DataTone; why: string }> = {
  booked: { label: "Booked service value", tone: "result", why: "Every visit on the calendar that is not cancelled or a no-show, at the price on your service list." },
  completed: { label: "Completed service value", tone: "positive", why: "Visits marked completed, at the price on your service list. What was charged can be different." },
  upcoming: { label: "Still to happen", tone: "result", why: "Confirmed visits that are not over yet. One in progress now is counted here." },
  past_open: { label: "Past, still confirmed", tone: "attention", why: "These visits should be over but are still marked confirmed. Open each one and mark it completed, cancelled or no-show." },
  cancelled: { label: "Cancelled", tone: "neutral", why: "Cancelled visits, at the price on your service list. They are not part of booked service value." },
  no_show: { label: "No-show", tone: "neutral", why: "Visits marked no-show, at the price on your service list. They are not part of booked service value." },
};
const SCOPE_LABEL: Record<ReportingPeriod, string> = { today: "Today", week: "This week", month: "This month" };
const INSIDE: readonly ValueGroup[] = ["completed", "upcoming", "past_open"];
const OUTSIDE: readonly ValueGroup[] = ["cancelled", "no_show"];
const CARD = "min-w-0 flex-col overflow-hidden rounded-xl border border-line bg-surface";

export const visitCount = (n: number) => `${n} visit${n === 1 ? "" : "s"}`;

function GroupRow({ group, sum, currency, onClick }: { group: ValueGroup; sum: ValueSum; currency: string; onClick: () => void }) {
  const body = (
    <>
      <span className="flex min-w-0 items-center gap-2"><DataDot tone={GROUP[group].tone} /><span className="min-w-0">{GROUP[group].label}</span></span>
      <span className="flex shrink-0 items-baseline gap-2"><span className="text-xs text-fg-muted md:max-lg:hidden">{sum.visits}</span><b className="font-medium tabular-nums">{money(sum.cents, currency)}</b></span>
    </>
  );
  const row = "flex min-h-11 w-full items-center justify-between gap-3 px-4 py-1.5 text-left text-sm";
  return sum.visits === 0 ? <div className={cx(row, "text-fg-muted")}>{body}</div> : (
    <button type="button" onClick={onClick} aria-label={`${GROUP[group].label}: ${money(sum.cents, currency)}, ${visitCount(sum.visits)}`} className={cx(row, "cursor-pointer", INTERACTIVE_ROW)}>{body}</button>
  );
}

function ScopeCard({ scope, visits, dates, currency, onOpen, className }: { scope: ReportingPeriod; visits: readonly ServiceVisit[]; dates: string; currency: string; onOpen: OpenDrill; className?: string }) {
  const t = serviceTotals(visits);
  const open = (group: ValueGroup) => onOpen({ title: `${GROUP[group].label}, ${SCOPE_LABEL[scope].toLowerCase()}`, why: GROUP[group].why, lines: serviceLines(visits, group), totalCents: t[group].cents });
  return (
    <section aria-label={`Service value, ${SCOPE_LABEL[scope].toLowerCase()}`} data-scope={scope} className={cx(CARD, className)}>
      <button type="button" disabled={t.booked.visits === 0} onClick={() => open("booked")} className={cx("flex w-full flex-col gap-1 p-4 text-left enabled:cursor-pointer", INTERACTIVE_ROW)}>
        <span className="flex w-full items-baseline justify-between gap-2 text-xs text-fg-muted"><b className="text-sm font-semibold text-fg">{SCOPE_LABEL[scope]}</b><span>{dates}</span></span>
        <span className="mt-1 text-xs text-fg-muted">{GROUP.booked.label}</span>
        <strong className="text-2xl font-semibold tabular-nums tracking-tight">{money(t.booked.cents, currency)}</strong>
        <Progress shareBp={t.booked.cents > 0 ? (t.completed.cents * 10_000) / t.booked.cents : 0} tone="positive" label={`Completed share of booked service value, ${SCOPE_LABEL[scope].toLowerCase()}`} />
        <span className="text-xs text-fg-muted">{t.booked.visits === 0 ? "No visits booked" : visitCount(t.booked.visits)}{t.booked.unpriced > 0 ? `, ${t.booked.unpriced} without a price` : ""}</span>
      </button>
      <div className="border-t border-line py-1">{INSIDE.map((g) => <GroupRow key={g} group={g} sum={t[g]} currency={currency} onClick={() => open(g)} />)}</div>
      <div className="border-t border-line pb-1 pt-2">
        <p className="px-4 text-xs text-fg-muted">Not in booked</p>
        {OUTSIDE.map((g) => <GroupRow key={g} group={g} sum={t[g]} currency={currency} onClick={() => open(g)} />)}
      </div>
    </section>
  );
}

const phoneOnly = (on: boolean) => (on ? "flex" : "hidden md:flex");

function ScopeSwitch({ scope, onScope }: { scope: ReportingPeriod; onScope: (s: ReportingPeriod) => void }) {
  return <SegmentedControl kind="buttons" label="Service value period" value={scope} onChange={onScope} items={SERVICE_SCOPES.map((key) => ({ key, label: SCOPE_LABEL[key] }))} className="self-start md:hidden" />;
}

export function ServiceValue({ book, currency, onOpen }: { book: ServiceBook; currency: string; onOpen: OpenDrill }) {
  const [scope, setScope] = useState<ReportingPeriod>("month");
  if (book.visits.length === 0) return <EmptyState title="No visits on the calendar yet" description="Booked and completed service value will show here once visits are booked." />;
  const cards = SERVICE_SCOPES.map((key) => { const p = scopePeriod(book.today, key); return { key, dates: rangeLabel(p), visits: visitsIn(book, p) ?? [] }; });
  const month = recordedValue(cards.find((c) => c.key === "month")!.visits);
  return (
    <div className="flex flex-col gap-3">
      <ScopeSwitch scope={scope} onScope={setScope} />
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        {cards.map((c) => <ScopeCard key={c.key} scope={c.key} visits={c.visits} dates={c.dates} currency={currency} onOpen={onOpen} className={phoneOnly(c.key === scope)} />)}
      </div>
      <Explain summary="What is service value?">
        The price on your service list for each visit on the calendar. It is not money received, and it changes if you change the price of a service. Weeks start on Sunday.
        Analytics can show a different completed value, because it uses the price recorded for each visit: {money(month.cents, currency)} for {visitCount(month.visits)} this month{month.missing > 0 ? `, with ${visitCount(month.missing)} that have no price recorded` : ""}.
      </Explain>
    </div>
  );
}

export function ServiceValueSkeleton() {
  return (
    <div className="flex flex-col gap-3" role="status" aria-label="Loading service value">
      <Skeleton className="h-12 w-64 rounded-lg md:hidden" />
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        {SERVICE_SCOPES.map((s) => (
          <div key={s} className={cx(CARD, phoneOnly(s === "month"), "h-[23.5rem] gap-4 p-4")}>
            <b className="text-sm font-semibold">{SCOPE_LABEL[s]}</b>
            <Skeleton className="h-8 w-32" />
            <Skeleton className="h-2.5 w-full rounded-full" />
            {[...INSIDE, ...OUTSIDE].map((g) => <Skeleton key={g} className="h-5 w-full" />)}
          </div>
        ))}
      </div>
    </div>
  );
}
