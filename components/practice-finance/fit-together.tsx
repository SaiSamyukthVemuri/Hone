"use client";

import { useId, useMemo, useState, type Ref } from "react";

import { Button } from "@/components/ui/button";
import { INTERACTIVE_ROW, cx } from "@/components/ui/control-base";
import { DATA_COLOR, type DataTone } from "@/components/ui/data-tone";
import { money, rangeLabel } from "@/lib/practice-finance/format";
import { UNEXPLAINED, buildMoneySteps, type MoneyStep, type MoneyStepKey, type StepRow } from "@/lib/practice-finance/money-steps";
import type { Period } from "@/lib/practice-finance/period";
import type { PeriodRevenue } from "@/lib/practice-finance/revenue";
import { visitsIn, type ServiceBook } from "@/lib/practice-finance/service-book";

import { Notice } from "./bits";
import { GROUP } from "./service-value";
import { visitDetail, type OpenDrill, type VisitLine } from "./visit-lines";

type Words = { readonly label: string; readonly why: string };

function wordsFor(taxLabel: string): Record<MoneyStepKey, Words> {
  return {
    booked: { label: GROUP.booked.label, why: "Today's list price of every visit in these dates that is not cancelled or a no-show." },
    upcoming: { label: GROUP.upcoming.label, why: "These visits are not over yet. One in progress now is counted here." },
    past_open: { label: GROUP.past_open.label, why: "These visits should be over, but they are still marked confirmed." },
    completed: { label: GROUP.completed.label, why: "The list price of every visit marked completed." },
    price_changed: { label: "Different from today's list price", why: "The price before tax recorded at the visit is not the price on your service list today. You may have charged a different price, or the list price may have changed since." },
    tax: { label: `${taxLabel} charged`, why: "Sales tax is part of what a client pays, but it is not service value." },
    waived: { label: "Waived", why: "You chose not to charge this amount." },
    not_collected: { label: "Not collected yet", why: "The visit is completed, but this part of its price has no confirmed payment." },
    unconfirmed: { label: "Payment not confirmed", why: "A payment on these visits is not confirmed, or was made in another currency." },
    above_price: { label: "Paid above the price", why: "The client paid more than the price recorded at the visit, or the price was lowered after they paid." },
    no_price_recorded: { label: "No price recorded at the visit", why: "Money was taken but no price was recorded, so Hone can't say why it differs from the list price." },
    open_visits: { label: "Paid on visits not completed", why: "These visits have a payment, but they are not marked completed." },
    fees: { label: "Cancellation and no-show fees", why: "Fees are money collected, but they are not service value." },
    refunds: { label: "Refunds", why: "Money given back is taken off the visit it was paid for, even when the refund came later." },
    unmatched: { label: "Not matched to a visit", why: "Hone can't match this amount to a visit, so it can't explain it." },
    collected: { label: "Net collected", why: "Payments taken, less every refund." },
    cancelled: { label: GROUP.cancelled.label, why: "Cancelled visits are never part of booked service value." },
    no_show: { label: GROUP.no_show.label, why: "No-shows are never part of booked service value. A fee you charged is in the steps above." },
  };
}

const LISTED: readonly MoneyStepKey[] = ["booked", "upcoming", "past_open", "completed", "cancelled", "no_show"];

export function stepLines(step: MoneyStep, currency: string): VisitLine[] {
  const line = (r: StepRow, i: number): VisitLine => ({
    key: `${r.appointmentId ?? "none"}-${i}`, appointmentId: r.appointmentId, date: r.date, title: r.visit?.client ?? (r.appointmentId ? "Visit" : "No visit"),
    detail: [r.visit && visitDetail(r.visit), r.from !== undefined && r.to !== undefined && (step.key === "price_changed" ? `today's list ${money(r.from, currency)}, recorded ${money(r.to, currency)}` : `due ${money(r.from, currency)}, paid ${money(r.to, currency)}`)].filter(Boolean).join(" · "),
    cents: LISTED.includes(step.key) && r.visit?.value.cents === null ? null : r.cents,
  });
  return step.rows.map(line).sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));
}

function toneOf(step: MoneyStep): DataTone {
  if (UNEXPLAINED.includes(step.key)) return "negative";
  if (step.kind === "total") return step.key === "booked" ? "result" : "positive";
  return step.cents < 0 ? "attention" : "comparison";
}

function Bar({ step, low, high }: { step: MoneyStep; low: number; high: number }) {
  const before = step.kind === "total" ? 0 : step.runningCents - step.cents;
  const at = (cents: number) => ((cents - low) / (high - low || 1)) * 100;
  const left = at(Math.min(before, step.runningCents));
  const width = at(Math.max(before, step.runningCents)) - left;
  return (
    <span aria-hidden="true" className="relative block h-1.5 w-full overflow-hidden rounded-full bg-surface-sunken">
      <span data-step-bar className="absolute inset-y-0 min-w-0.5 rounded-full" style={{ left: `${left}%`, width: `${width}%`, background: DATA_COLOR[toneOf(step)] }} />
    </span>
  );
}

function StepRowButton({ step, words, range, currency, onOpen }: { step: MoneyStep; words: Words; range: { low: number; high: number } | null; currency: string; onOpen: OpenDrill }) {
  const total = step.kind === "total";
  const amount = `${step.kind === "step" && step.cents > 0 ? "+" : ""}${money(step.cents, currency)}`;
  const body = (
    <>
      <span className="flex w-full items-baseline justify-between gap-3">
        <span className={cx("min-w-0 text-sm", total ? "font-semibold" : "font-medium")}>{words.label}</span>
        <span className={cx("shrink-0 text-sm tabular-nums", total ? "font-semibold" : "font-medium")}>{amount}</span>
      </span>
      {range ? <Bar step={step} low={range.low} high={range.high} /> : null}
      <span className="text-xs text-fg-muted">{words.why}</span>
    </>
  );
  const row = "flex min-h-11 w-full flex-col gap-1.5 px-4 py-3 text-left";
  return (
    <li data-step={step.key} className="border-t border-line first:border-t-0">
      {step.rows.length === 0 ? <div className={row}>{body}</div> : (
        <button type="button" onClick={() => onOpen({ title: words.label, why: words.why, lines: stepLines(step, currency), totalCents: step.cents })} className={cx(row, "cursor-pointer", INTERACTIVE_ROW)}>{body}</button>
      )}
    </li>
  );
}

function sentence(booked: number, completed: number, collected: number, m: (cents: number) => string): string {
  const open = booked - completed, gap = collected - completed;
  const first = open === 0 ? "Everything booked is completed." : `${m(open)} of what is booked is not completed.`;
  return `${first} ${gap === 0 ? "Net collected is the same as the completed value." : `Net collected is ${m(Math.abs(gap))} ${gap < 0 ? "less" : "more"} than the completed value.`}`;
}

export function FitTogether({ book, paid, period, currency, taxLabel, expanded, onExpanded, toggleRef, onOpen }: { book: ServiceBook; paid: Extract<PeriodRevenue, { ok: true }>; period: Period; currency: string; taxLabel: string; expanded: boolean; onExpanded: (open: boolean) => void; toggleRef: Ref<HTMLDivElement>; onOpen: OpenDrill }) {
  const id = useId();
  const [words] = useState(() => wordsFor(taxLabel));
  const { steps, asides, unexplained } = useMemo(() => buildMoneySteps({ visits: visitsIn(book, period) ?? [], entries: paid.entries, netCollectedCents: paid.totals.netCollectedCents }), [book, paid, period]);
  const m = (cents: number) => money(cents, currency);
  const amount = (key: MoneyStepKey) => steps.find((s) => s.key === key)!.cents;
  const reach = steps.map((s) => s.runningCents);
  const range = { low: Math.min(0, ...reach), high: Math.max(0, ...reach) };
  if (asides.length === 0 && steps.every((s) => s.rows.length === 0)) return <p className="text-sm text-fg-muted">No visits or payments in these dates.</p>;
  return (
    <div className="flex flex-col gap-3">
      <dl className="grid grid-cols-1 gap-x-3 gap-y-1 sm:grid-cols-3">
        {(["booked", "completed", "collected"] as const).map((key) => (
          <div key={key} className="flex items-baseline justify-between gap-3 sm:flex-col sm:justify-start sm:gap-0">
            <dt className="text-xs text-fg-muted">{words[key].label}</dt>
            <dd className="text-lg font-semibold tabular-nums tracking-tight">{m(amount(key))}</dd>
          </div>
        ))}
      </dl>
      <p className="text-sm">{sentence(amount("booked"), amount("completed"), amount("collected"), m)}</p>
      {unexplained.rows > 0 ? <Notice tone="warning">Hone can&apos;t explain {unexplained.rows === 1 ? "1 amount" : `${unexplained.rows} amounts`} here, {m(unexplained.cents)} in all. The steps show where.</Notice> : null}
      <div ref={toggleRef}><Button aria-expanded={expanded} aria-controls={id} onClick={() => onExpanded(!expanded)}>{expanded ? "Hide the steps" : "Show the steps"}</Button></div>
      {expanded ? (
        <div id={id} className="flex flex-col gap-3">
          <ol aria-label={`From booked service value to net collected, ${rangeLabel(period)}`} className="flex flex-col overflow-hidden rounded-lg border border-line">
            {steps.map((s) => <StepRowButton key={s.key} step={s} words={words[s.key]} range={range} currency={currency} onOpen={onOpen} />)}
          </ol>
          {asides.length > 0 ? (
            <div className="flex flex-col gap-2">
              <h3 className="text-xs text-fg-muted">Not in booked</h3>
              <ul className="flex flex-col overflow-hidden rounded-lg border border-line">{asides.map((s) => <StepRowButton key={s.key} step={s} words={words[s.key]} range={null} currency={currency} onOpen={onOpen} />)}</ul>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
