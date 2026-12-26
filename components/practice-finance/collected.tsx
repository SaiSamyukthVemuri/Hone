"use client";

import { useMemo, useState } from "react";

import { Donut } from "@/components/charts/donut";
import { TrendChart } from "@/components/charts/trend-chart";
import type { DataTone } from "@/components/ui/data-tone";
import { EmptyState } from "@/components/ui/empty-state";
import { Explain } from "@/components/ui/explain";
import { MetricTile } from "@/components/ui/metric-tile";
import { Panel } from "@/components/ui/panel";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { COLLECTION_UNITS, collectedRows, collectionBuckets, defaultUnit, unitFits, type CollectedView, type CollectionUnit } from "@/lib/practice-finance/collections";
import { dayLabel, money, monthLabel, rangeLabel } from "@/lib/practice-finance/format";
import type { Period } from "@/lib/practice-finance/period";
import type { PnlColumn } from "@/lib/practice-finance/profit-and-loss";
import { revenueForPeriod, type PaymentMethodKey, type RevenueBook } from "@/lib/practice-finance/revenue";

import { MonthsLoading } from "./bits";
import { visitCount } from "./service-value";
import { collectedLines, type OpenDrill } from "./visit-lines";

const UNIT_LABEL: Record<CollectionUnit, string> = { day: "Day", week: "Week", month: "Month" };
const METHOD: ReadonlyArray<{ key: PaymentMethodKey; label: string; tone: DataTone }> = [
  { key: "card", label: "Card", tone: "positive" },
  { key: "cash", label: "Cash", tone: "result" },
  { key: "e_transfer", label: "E-transfer", tone: "comparison" },
  { key: "other", label: "Other", tone: "neutral" },
];
const MOST_TICKS = 8;

export function Collected({ revenue, period, today, currency, taxLabel, moneyIn, onOpen, loading = [] }: { loading?: readonly string[]; revenue: RevenueBook; period: Period; today: string; currency: string; taxLabel: string; moneyIn: PnlColumn | null; onOpen: OpenDrill }) {
  const [picked, setPicked] = useState<CollectionUnit | null>(null);
  const unit = picked && unitFits(picked, period) ? picked : defaultUnit(period);
  const r = useMemo(() => revenueForPeriod(revenue, period), [revenue, period]);
  const buckets = useMemo(() => collectionBuckets(revenue, period, unit, today), [revenue, period, unit, today]);
  const m = (cents: number) => money(cents, currency);
  if (!r.ok && r.months.some((x) => loading.includes(x))) return <Panel title="Money collected"><MonthsLoading /></Panel>;
  if (!r.ok) return <Panel title="Money collected"><p className="text-sm text-fg-muted">Money collected isn&apos;t available for all of these dates, so no total is shown.</p></Panel>;
  const t = r.totals;
  const open = (title: string, view: CollectedView, totalCents: number, from: Period = period) => (r.entriesComplete
    ? () => onOpen({ title, lines: collectedLines(collectedRows(r.entries.filter((e) => e.date >= from.start && e.date <= from.end), view)), totalCents })
    : undefined);
  const label = (b: Period) => (unit === "month" ? monthLabel(b.start.slice(0, 7)) : rangeLabel(b));
  const every = buckets ? Math.ceil(buckets.length / MOST_TICKS) : 1;
  const tick = (b: Period, i: number) => (i % every !== 0 ? "" : unit === "month" ? monthLabel(b.start.slice(0, 7)).slice(0, 3) : unit === "day" ? String(Number(b.start.slice(8))) : dayLabel(b.start));
  const methods = t.grossByMethod;
  const parts = methods ? METHOD.filter((x) => (methods[x.key] ?? 0) !== 0).map((x) => ({ key: x.key, label: x.label, value: methods[x.key]!, tone: x.tone })) : [];
  const none = t.grossCollectedCents === 0 && t.refundsCents === 0;
  const foreign = r.entries.filter((e) => e.otherCurrency).length;
  const notCounted = [
    foreign > 0 && `${visitCount(foreign)} ${foreign === 1 ? "has" : "have"} a payment in another currency, which is not counted here.`,
    none && t.unresolvedCount > 0 && `${t.unresolvedCount} ${t.unresolvedCount === 1 ? "payment is still settling, so it is" : "payments are still settling, so they are"} not counted yet.`,
  ].filter(Boolean).join(" ");
  return (
    <Panel title="Money collected" aside={`${rangeLabel(period)}, by visit day`}>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <MetricTile size="compact" label="Net collected" tone="positive" value={m(t.netCollectedCents)} className="max-sm:col-span-2" onClick={open("Net collected", "net", t.netCollectedCents)} />
        <MetricTile size="compact" label="Payments taken" value={m(t.grossCollectedCents)} onClick={open("Payments taken", "gross", t.grossCollectedCents)} />
        <MetricTile size="compact" label="Refunds" value={m(0 - t.refundsCents)} onClick={open("Refunds", "refunds", 0 - t.refundsCents)} />
      </div>
      {t.listedApartCents > 0 ? <p className="text-sm">Statements and Analytics show {m(t.netCollectedCents + t.listedApartCents)} collected for these dates. They list {m(t.listedApartCents)} of refunds separately. Books takes those refunds off, which leaves {m(t.netCollectedCents)}.</p> : null}
      {none ? <EmptyState inset title={notCounted ? "No payments counted in these dates" : "No confirmed payments in these dates"} description={notCounted || "Payments show here on the day of the visit they pay for."} /> : <div className="grid grid-cols-1 gap-5 lg:grid-cols-[1.4fr_1fr]">
        <div className="flex min-w-0 flex-col gap-3">
          <SegmentedControl kind="buttons" label="Show collections by" value={unit} onChange={setPicked} className="self-start" items={COLLECTION_UNITS.map((key) => ({ key, label: UNIT_LABEL[key], disabled: !unitFits(key, period) }))} />
          {buckets === null ? <p className="text-sm text-fg-muted">Payments for these dates are only known by the month. Choose Month to see them.</p>
            : buckets.length === 0 ? <p className="text-sm text-fg-muted">These dates have not come yet.</p> : (
              <TrendChart key={`${unit}-${period.start}-${period.end}`} format={m} series={[{ name: "Net collected", tone: "positive", negativeTone: "negative" }]}
                data={buckets.map((b, i) => ({ key: b.start, label: label(b), tick: tick(b, i), values: [b.netCents] }))}
                onPick={(key) => { const b = buckets.find((x) => x.start === key); if (b) open(`Net collected, ${label(b)}`, "net", b.netCents, b)?.(); }} />
            )}
        </div>
        <div className="flex min-w-0 flex-col gap-3">
          <h3 className="text-xs text-fg-muted">Payments taken, by method</h3>
          {methods === null ? <p className="text-sm text-fg-muted">The payment method isn&apos;t available for all of these dates.</p>
            : <Donut parts={parts} total={t.grossCollectedCents} format={m} centerLabel="Taken" onPick={(key) => { const p = METHOD.find((x) => x.key === key)!; open(`${p.label} payments`, p.key, methods[p.key] ?? 0)?.(); }} />}
        </div>
      </div>}
      {!none && notCounted ? <p className="text-xs text-fg-muted">{notCounted}</p> : null}
      {t.waivedCents > 0 ? <p className="text-xs text-fg-muted">{m(t.waivedCents)} was waived. It was never collected, so it is not in these totals.</p> : null}
      <Explain summary="How is this counted?">
        Payments received, less every refund, on the day of the visit. Statements and Analytics take off only a card payment that was refunded in full, and list other refunds separately. A refund counts against the visit it pays back, whatever day it was made. Tax is included.
        Card disputes are not taken off. A part refund made in Stripe instead of Hone can be missing here. Check Stripe for both.
        {moneyIn ? ` Net collected ${m(moneyIn.statementNetCents)}${moneyIn.externalIncomeCents !== 0 ? `, plus ${m(moneyIn.externalIncomeCents)} recorded outside Hone` : ""}${moneyIn.taxCollectedCents ? `, less ${m(moneyIn.taxCollectedCents)} ${taxLabel}` : ""}, is the Money in of ${m(moneyIn.netRevenueCents)} under Performance.` : ""}
      </Explain>
    </Panel>
  );
}
