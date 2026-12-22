"use client";

import { useState } from "react";

import { TrendChart } from "@/components/charts/trend-chart";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { StatusPill } from "@/components/ui/status-pill";
import { dayLabel, money, rangeLabel } from "@/lib/practice-finance/format";
import { AHEAD_DAYS, aheadPeriod, aheadSpans, sumOf, visitsIn, type AheadDays, type ServiceBook } from "@/lib/practice-finance/service-book";

import { visitCount } from "./service-value";
import { serviceLines, type OpenDrill } from "./visit-lines";

const WHY = "Confirmed visits that have not started yet, at the price on your service list. None of this is money received.";

export function LookingAhead({ book, currency, onOpen }: { book: ServiceBook; currency: string; onOpen: OpenDrill }) {
  const [days, setDays] = useState<AheadDays>(30);
  const period = aheadPeriod(book.today, days);
  const visits = visitsIn(book, period) ?? [];
  const total = sumOf(visits, "upcoming");
  const spans = aheadSpans(book.visits, book.today, days);
  const every = Math.ceil(spans.length / 7);
  const m = (cents: number) => money(cents, currency);
  const open = (title: string, from: { start: string; end: string }, cents: number) => onOpen({ title, why: WHY, lines: serviceLines(book.visits.filter((v) => v.date >= from.start && v.date <= from.end), "upcoming"), totalCents: cents });
  return (
    <div className="flex flex-col gap-3">
      <SegmentedControl kind="buttons" label="Days ahead" value={String(days)} onChange={(d) => setDays(Number(d) as AheadDays)} className="self-start" items={AHEAD_DAYS.map((d) => ({ key: String(d), label: `${d} days` }))} />
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
        <button type="button" disabled={total.visits === 0} onClick={() => open(`Scheduled service value, next ${days} days`, period, total.cents)} className={cx("rounded-md text-left enabled:cursor-pointer", FOCUS_RING)}>
          <span className="block text-xs text-fg-muted">Scheduled service value, next {days} days</span>
          <strong className="block text-2xl font-semibold tabular-nums tracking-tight">{m(total.cents)}</strong>
          <span className="block text-xs text-fg-muted">{total.visits === 0 ? "No visits booked" : visitCount(total.visits)}{total.unpriced > 0 ? `, ${total.unpriced} without a price` : ""} · {rangeLabel(period)}, today included</span>
        </button>
        <StatusPill tone="info">Scheduled, not received</StatusPill>
      </div>
      {total.visits === 0 ? null : (
        <TrendChart key={days} format={m} series={[{ name: "Scheduled", tone: "result", scheduled: true }]}
          data={spans.map((s, i) => ({ key: s.start, label: rangeLabel(s), tick: i % every === 0 ? dayLabel(s.start) : "", values: [s.cents] }))}
          onPick={(key) => { const s = spans.find((x) => x.start === key); if (s) open(`Scheduled, ${rangeLabel(s)}`, s, s.cents); }} />
      )}
    </div>
  );
}
