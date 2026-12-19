"use client";

import { SectionLabel } from "@/components/ui/section-label";
import { money, monthLabel, percentFromBp } from "@/lib/practice-finance/format";
import type { Overview } from "@/lib/practice-finance/overview";
import { BOTTOM_LINE_LABEL } from "@/lib/practice-finance/profit-and-loss";

import { PeriodRefused } from "./period-refused";

import { Change, Figure, Notice } from "./bits";

type Trend = Extract<Overview, { ok: true }>["trend"];

function TrendChart({ trend, currency }: { trend: Trend; currency: string }) {
  const max = Math.max(1, ...trend.flatMap((t) => [t.revenueCents ?? 0, t.expensesCents]));
  const w = 640;
  const h = 180;
  const slot = w / Math.max(1, trend.length);
  const bar = Math.max(4, slot / 3 - 2);
  return (
    <figure className="flex flex-col gap-2">
      <svg viewBox={`0 0 ${w} ${h + 24}`} role="img" aria-label="Net revenue and spending by month" className="w-full">
        {trend.map((t, i) => {
          const x = i * slot + slot / 2;
          const rh = (Math.max(0, t.revenueCents ?? 0) / max) * h;
          const eh = (Math.max(0, t.expensesCents) / max) * h;
          return (
            <g key={t.month}>
              <rect x={x - bar - 1} y={h - rh} width={bar} height={rh} rx="2" className="fill-fg">
                <title>{t.revenueCents === null ? `${monthLabel(t.month)}: revenue unavailable` : `${monthLabel(t.month)} money in ${money(t.revenueCents, currency)}`}</title>
              </rect>
              <rect x={x + 1} y={h - eh} width={bar} height={eh} rx="2" className="fill-line-strong">
                <title>{`${monthLabel(t.month)} spending ${money(t.expensesCents, currency)}`}</title>
              </rect>
              <text x={x} y={h + 16} textAnchor="middle" className="fill-fg-muted" fontSize="11">{monthLabel(t.month).slice(0, 3)}</text>
            </g>
          );
        })}
      </svg>
      <figcaption className="flex gap-4 text-xs text-fg-muted">
        <span className="flex items-center gap-1"><span className="inline-block h-2.5 w-2.5 rounded-sm bg-fg" /> Net revenue</span>
        <span className="flex items-center gap-1"><span className="inline-block h-2.5 w-2.5 rounded-sm bg-line-strong" /> Spending</span>
      </figcaption>
    </figure>
  );
}

export function OverviewPanel({ overview, currency, taxLabel, multi, outstandingHref }: { overview: Overview; currency: string; taxLabel: string; multi: boolean; outstandingHref: string | null }) {
  if (!overview.ok) return <PeriodRefused reason={overview.reason} months={overview.months} />;
  const c = overview.current;
  const taxInclusive = c.bottomLineKind === "cash_surplus_tax_inclusive";
  const spend = c.operatingTotalCents + c.processingFeesCents;
  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Figure label={taxInclusive ? "Money in, after refunds (tax included)" : `Money in, after refunds and ${taxLabel}`} value={money(c.netRevenueCents, currency)} note={<Change bp={overview.revenueChangeBp} />} />
        <Figure label="Spending" value={money(spend, currency)} note={<Change bp={overview.expensesChangeBp} goodWhenUp={false} />} />
        <Figure label={taxInclusive ? "Cash surplus (tax included)" : BOTTOM_LINE_LABEL[c.bottomLineKind]} value={money(c.bottomLineCents, currency)} tone={c.bottomLineCents < 0 ? "bad" : "default"} note={c.marginBp === null ? "No revenue yet" : `${percentFromBp(c.marginBp)} of money in`} />
      </div>
      {taxInclusive ? (
        <Notice>Hone hasn&apos;t recorded {taxLabel} on every payment in this period, so money in still includes any {taxLabel} you collected. That makes the last figure a cash surplus, not a profit.</Notice>
      ) : null}
      {overview.unresolvedPayments > 0 ? (
        <Notice tone="warning">{overview.unresolvedPayments} payment{overview.unresolvedPayments === 1 ? " is" : "s are"} still settling, so {overview.unresolvedPayments === 1 ? "it isn't" : "they aren't"} counted yet.</Notice>
      ) : null}

      <section className="flex flex-col gap-3">
        <SectionLabel as="h2">Last 12 months</SectionLabel>
        <TrendChart trend={overview.trend} currency={currency} />
      </section>

      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        <section className="flex flex-col gap-2">
          <SectionLabel as="h2">Visits</SectionLabel>
          <dl className="flex flex-col">
            {[
              ["Paid visits", overview.visits.toLocaleString()],
              ["Average per visit", overview.averageVisitCents === null ? "Not enough data" : money(overview.averageVisitCents, currency)],
              ["Per treatment hour", overview.revenuePerTreatmentHourCents === null ? "Not enough data" : money(overview.revenuePerTreatmentHourCents, currency)],
              ["Refunds", money(c.refundsCents, currency)],
            ].map(([k, v]) => (
              <div key={k} className="flex items-baseline justify-between border-t border-line py-2 first:border-t-0">
                <dt className="text-sm">{k}</dt>
                <dd className="text-sm font-medium tabular-nums">{v}</dd>
              </div>
            ))}
          </dl>
        </section>
        <section className="flex flex-col gap-2">
          <SectionLabel as="h2">Where the money went</SectionLabel>
          {overview.topCategories.length === 0 ? (
            <p className="text-sm text-fg-muted">No expenses in this period yet.</p>
          ) : (
            <ul className="flex flex-col">
              {overview.topCategories.map((t) => (
                <li key={t.label} className="flex items-baseline justify-between border-t border-line py-2 first:border-t-0">
                  <span className="text-sm">{t.label}</span>
                  <span className="text-sm font-medium tabular-nums">{money(t.cents, currency)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {multi && overview.byPractitioner.length > 0 ? (
        <section className="flex flex-col gap-2">
          <SectionLabel as="h2">Money in by practitioner</SectionLabel>
          <ul className="flex flex-col">
            {overview.byPractitioner.map((p) => (
              <li key={p.name} className="flex items-baseline justify-between border-t border-line py-2 first:border-t-0">
                <span className="text-sm">{p.name}</span>
                <span className="text-sm font-medium tabular-nums">{money(p.cents, currency)}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {outstandingHref ? (
        <a href={outstandingHref} className="text-sm font-medium text-fg underline underline-offset-4">See what clients still owe</a>
      ) : null}
    </div>
  );
}
