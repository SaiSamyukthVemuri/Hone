"use client";

import { Fragment, useState } from "react";

import { Donut } from "@/components/charts/donut";
import { TrendChart, type TrendSeries } from "@/components/charts/trend-chart";
import { cx, CONTROL_MIN_TOUCH, FOCUS_RING } from "@/components/ui/control-base";
import { STATUS_DATA_TONE, seriesTone, type DataTone } from "@/components/ui/data-tone";
import { MetricTile } from "@/components/ui/metric-tile";
import { Panel } from "@/components/ui/panel";
import { Progress } from "@/components/ui/progress";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { StatusPill } from "@/components/ui/status-pill";
import { Trend } from "@/components/ui/trend";
import { BUDGET_STATUS_TEXT, type BudgetView } from "@/lib/practice-finance/budgets";
import type { DrillQuery } from "@/lib/practice-finance/drill";
import { comparedLabels, money, monthLabel, percentFromBp } from "@/lib/practice-finance/format";
import type { Overview } from "@/lib/practice-finance/overview";
import { monthEnd } from "@/lib/practice-finance/period";
import { HOURLY_LABEL, type Profitability } from "@/lib/practice-finance/profitability";
import { spendingCents } from "@/lib/practice-finance/profit-and-loss";
import { FEE_TAX_KEY, FEE_TAX_LABEL, feeText, HONE_FEE_KEY, HONE_FEE_LABEL, honeMissing, missingFeeNotes, NET_AFTER_FEES_LABEL, RECORDED_FEE_KEY, RECORDED_FEE_LABEL, STRIPE_FEE_KEY, STRIPE_FEE_LABEL, stripeMissing, uncheckedNote, undecidedNote } from "@/lib/practice-finance/stripe-fees";

import { Notice } from "./bits";
import { PeriodRefused } from "./period-refused";

type Ok = Extract<Overview, { ok: true }>;

const BUDGET_TONE = { on_track: "success", near_limit: "warning", over: "danger" } as const;

const VIEWS = [
  { key: "inout", label: "In and out" },
  { key: "net", label: "Result" },
  { key: "yoy", label: "Year over year" },
] as const;
const INCOME_TONES: readonly DataTone[] = ["positive", "result", "comparison"];

export function OverviewPanel({
  overview, loading = [], currency, taxLabel, multi, profitability, budgets, onDrill, onGoProfitability, onGoBudgets, onGoFees, period,
}: {
  overview: Overview;
  loading?: readonly string[];
  currency: string;
  taxLabel: string;
  multi: boolean;
  profitability: Profitability | null;
  budgets: BudgetView;
  onDrill: (q: DrillQuery, title: string, total: number) => void;
  onGoProfitability: () => void;
  onGoBudgets: () => void;
  onGoFees: () => void;
  period: { start: string; end: string };
}) {
  const [view, setView] = useState<"inout" | "net" | "yoy">("inout");
  const [allCats, setAllCats] = useState(false);
  if (!overview.ok) return <PeriodRefused reason={overview.reason} months={overview.months} loading={loading} />;
  const o: Ok = overview;
  const c = o.current;
  const m = (x: number) => money(x, currency);
  const inclusive = c.bottomLineKind === "cash_surplus_tax_inclusive";
  const bottomLabel = inclusive ? "Cash surplus" : "Est. operating profit";
  const spend = spendingCents(c);
  const hasRefund = o.spending.some(x => x.cents < 0);
  const top = hasRefund ? o.spending : o.spending.slice(0, 5);
  const rest = o.spending.slice(top.length);
  const slice = (x: (typeof o.spending)[number], i: number) => ({ key: x.key, label: x.label, value: x.cents, tone: seriesTone(i) });
  const parts = [...top.map(slice), ...(rest.length ? [{ key: "__rest", label: "Remaining categories", value: rest.reduce((a, x) => a + x.cents, 0), tone: "neutral" as const }] : [])];
  const trendData = o.trend.map((t) => ({
    key: t.month,
    label: monthLabel(t.month),
    tick: monthLabel(t.month).slice(0, 3),
    values: view === "net" ? [t.bottomLineCents] : [t.revenueCents, view === "yoy" ? t.lastYearRevenueCents : t.revenueCents === null ? null : t.expensesCents],
  }));
  const series: Record<typeof view, TrendSeries[]> = {
    inout: [{ name: "Money in", tone: "positive" }, { name: "Spending", tone: "attention" }],
    net: [{ name: bottomLabel, tone: "result", negativeTone: "negative" }],
    yoy: [{ name: "This year", tone: "positive" }, { name: "Last year", tone: "comparison" }],
  };
  const p = profitability;
  const absent = loading.length > 0 ? "Loading" : "Not available";
  const waiting = o.compared.previous === null && loading.length > 0;
  const change = (bp: number | null, goodWhenUp = true) => (bp === null && waiting ? undefined : { bp, goodWhenUp });
  const fees = c.paymentFees;
  const feeLines = fees ? [
    { key: STRIPE_FEE_KEY, label: STRIPE_FEE_LABEL, cents: fees.stripeCents, missing: stripeMissing(fees) },
    ...(fees.honeCount > 0 ? [{ key: HONE_FEE_KEY, label: HONE_FEE_LABEL, cents: fees.honeCents, missing: honeMissing(fees) }] : []),
    ...(fees.taxCents !== 0 ? [{ key: FEE_TAX_KEY, label: FEE_TAX_LABEL, cents: fees.taxCents }] : []),
    ...(c.recordedFeesCents !== 0 ? [{ key: RECORDED_FEE_KEY, label: RECORDED_FEE_LABEL, cents: c.recordedFeesCents }] : []),
  ].map((l) => ({ ...l, text: l.missing ? feeText(l.cents, l.missing, m(-l.cents)) : m(-l.cents) })) : [];
  const notes = fees ? missingFeeNotes(fees) : { waiting: [], lasting: [] };
  const missing = [...notes.waiting, ...notes.lasting];
  const cat = (key: string) => o.spending.find((x) => x.key === key);
  const before = o.compared.previous && comparedLabels(o.compared.current, o.compared.previous);
  const yearBefore = o.compared.lastYear && comparedLabels(o.compared.current, o.compared.lastYear);

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <MetricTile label="Money in" tone="positive" value={m(c.netRevenueCents)} change={change(o.revenueChangeBp)} history={{ values: o.trend.map((t) => t.revenueCents), label: "Money in over the last 12 months" }} onClick={() => onDrill({ kind: "income", ...period }, "Money in", c.netRevenueCents)} />
        <MetricTile label="Spending" tone="attention" value={m(spend)} change={change(o.expensesChangeBp, false)} history={{ values: o.trend.map((t) => (t.revenueCents === null ? null : t.expensesCents)), label: "Spending over the last 12 months" }} onClick={() => onDrill({ kind: "spending", ...period }, "Spending", spend)} />
        <MetricTile label={bottomLabel} tone={c.bottomLineCents < 0 ? "negative" : "result"} value={m(c.bottomLineCents)} change={change(o.bottomLineChangeBp)} history={{ values: o.trend.map((t) => t.bottomLineCents), label: `${bottomLabel} over the last 12 months` }} />
      </div>
      <p role={loading.length > 0 ? "status" : undefined} className="text-xs text-fg-muted">{before ? `Changes compare ${before[0]} with ${before[1]}.` : waiting ? "" : "There is no earlier period to compare with."} {o.feesMissing ? "Spending and the result have no percentage, because the two periods don't both have card payment fees for every month. " : ""}{loading.length > 0 ? "The earlier months are still loading." : "Mini charts show the last 12 months."} Equipment purchases and refundable deposits are kept out of spending.</p>
      {inclusive ? <Notice tone="warning">Hone hasn&apos;t recorded {taxLabel} on every payment in this period, so money in and the cash surplus include any {taxLabel} collected. Nothing is estimated.</Notice> : null}
      {o.unresolvedPayments > 0 ? <Notice tone="warning">{o.unresolvedPayments} payment{o.unresolvedPayments === 1 ? " is" : "s are"} still settling and not counted yet.</Notice> : null}
      {fees && (missing.length > 0 || fees.uncheckedCount > 0 || fees.undecided.length > 0) ? (
        <Notice tone="warning">
          {missing.length > 0 ? `${missing.join(" ")} Those fees aren't in the totals. ` : ""}
          {fees.uncheckedCount > 0 ? `${uncheckedNote(fees)} ` : ""}
          {fees.undecided.length > 0 ? `${undecidedNote(fees.undecided.length)} ` : ""}
          <button type="button" onClick={onGoFees} className={cx("underline underline-offset-4", FOCUS_RING)}>See payment fees</button>
        </Notice>
      ) : null}

      {p ? (
        <div className="grid grid-cols-2 items-center gap-3 rounded-xl border border-line bg-surface-sunken p-4 sm:grid-cols-4">
          <div><span className="block text-xs text-fg-muted">{HOURLY_LABEL}</span><b className="text-lg tabular-nums">{p.revenuePerTreatmentHour.value === null ? absent : m(p.revenuePerTreatmentHour.value)}</b></div>
          <div><span className="block text-xs text-fg-muted">{inclusive ? "Cash surplus" : "Profit"} per billable hour</span><b className="text-lg tabular-nums">{p.profitPerBillableHour.value === null ? absent : m(p.profitPerBillableHour.value)}</b></div>
          <div><span className="block text-xs text-fg-muted">Consumables bought per visit</span><b className="text-lg tabular-nums">{p.consumablesPerAppointment.value === null ? absent : m(p.consumablesPerAppointment.value)}</b></div>
          <button type="button" onClick={onGoProfitability} className={cx("justify-self-start rounded-md px-3 text-sm font-medium underline underline-offset-4 sm:justify-self-end", CONTROL_MIN_TOUCH, FOCUS_RING)}>See profitability</button>
          <p className="col-span-full text-xs text-fg-muted">Completed visits with no payment yet are left out of these figures. A visit that was paid and then refunded still counts.</p>
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1.4fr_1fr]">
        <Panel title="Last 12 months" aside={<SegmentedControl kind="buttons" label="Chart view" value={view} onChange={setView} items={VIEWS} />}>
          <TrendChart data={trendData} series={series[view]} format={m} onPick={(month) => {
            const point = o.trend.find((t) => t.month === month);
            if (!point || point.revenueCents === null) return;
            onDrill({ kind: "income", start: `${month}-01`, end: monthEnd(month), taxSeparated: point.taxSeparated }, `Money in, ${monthLabel(month)}`, point.revenueCents);
          }} />
          {view === "yoy" ? <p className="flex items-center gap-2 text-xs text-fg-muted">{yearBefore ? `Money in for ${yearBefore[0]}, against ${yearBefore[1]}:` : "Money in against the same dates last year:"} {o.revenueYoyBp === null ? (loading.length > 0 ? "still loading" : "no figure to compare") : <Trend bp={o.revenueYoyBp} />}</p> : null}
        </Panel>
        <Panel title="Spending by category" aside={m(spend)}>
          {hasRefund && <p className="text-xs text-fg-muted">The ring shows positive categories only. The total includes net refunds.</p>}
          <Donut
            parts={allCats ? o.spending.map(slice) : parts}
            total={spend} format={m} centerLabel="Total"
            onPick={(key) => (key === "__rest" ? setAllCats(true) : onDrill({ kind: "spending", ...period, categoryKey: key }, cat(key)?.label ?? "Spending", cat(key)?.cents ?? 0))}
          />
          {rest.length ? <button type="button" onClick={() => setAllCats(!allCats)} className={cx("inline-flex min-h-[44px] items-center self-start text-xs underline underline-offset-4 pointer-fine:min-h-0", FOCUS_RING)}>{allCats ? "Show fewer" : `See all ${o.spending.length} categories`}</button> : null}
        </Panel>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Panel title="Money in by category">
          <ul className="flex flex-col gap-2">
            {o.income.map((x, i) => (
              <li key={x.key}>
                <button type="button" onClick={() => onDrill(x.key === "hone_statements" ? { kind: "income", ...period, source: "hone", treatmentsOnly: true } : x.key === "hone_fees" ? { kind: "income", ...period, source: "hone", modality: "fees" } : { kind: "income", ...period, source: "external", categoryKey: x.key.slice("external_".length) }, x.label, x.cents)} className={cx("flex min-h-[44px] w-full flex-col justify-center gap-1 rounded-md text-left hover:bg-surface-sunken pointer-fine:min-h-0", FOCUS_RING)}>
                  <span className="flex justify-between text-sm"><span>{x.label}</span><b className="tabular-nums">{m(x.cents)}</b></span>
                  <Progress shareBp={c.netRevenueCents > 0 ? (x.cents * 10_000) / c.netRevenueCents : 0} tone={INCOME_TONES[i % INCOME_TONES.length]!} label={`${x.label} share of money in`} />
                </button>
              </li>
            ))}
          </ul>
          <dl className="grid grid-cols-2 gap-2 border-t border-line pt-3 text-sm">
            {fees ? (
              <>
                <dt className="text-fg-muted">Money in{c.refundsCents !== 0 ? <span className="block text-xs">{m(c.refundsCents)} in refunds is already taken off</span> : null}</dt><dd className="text-right font-semibold tabular-nums">{m(c.netRevenueCents)}</dd>
                {feeLines.map((l) => (
                  <Fragment key={l.key}>
                    <dt className="text-fg-muted">{l.label}</dt>
                    <dd className="text-right font-semibold tabular-nums">
                      {l.cents === 0 && l.text !== m(0) ? l.text : <button type="button" onClick={() => onDrill({ kind: "spending", ...period, categoryKey: l.key }, l.label, l.cents)} className={cx("rounded-sm underline decoration-line-strong underline-offset-4 hover:decoration-fg", FOCUS_RING)} aria-label={`${l.label}: ${l.text}. Show transactions`}>{l.text}</button>}
                    </dd>
                  </Fragment>
                ))}
                <dt>{NET_AFTER_FEES_LABEL}</dt><dd className="text-right font-semibold tabular-nums">{m(c.netAfterFeesCents)}</dd>
              </>
            ) : <><dt className="text-fg-muted">Refunds</dt><dd className="text-right font-semibold tabular-nums">{m(c.refundsCents)}</dd><dt className="text-fg-muted">{c.feeLabel ?? "Processing fees"}</dt><dd className="text-right font-semibold tabular-nums">{m(c.processingFeesCents)}</dd></>}
          </dl>
        </Panel>

        <Panel title="Budgets and target" aside={<button type="button" onClick={onGoBudgets} className={cx("inline-flex min-h-[44px] min-w-[44px] items-center justify-end underline underline-offset-4 pointer-fine:min-h-0", FOCUS_RING)}>Edit</button>}>
          {!budgets.ok ? <p className="text-sm text-fg-muted">{budgets.reason === "currency" ? "Your budgets were set in another currency. Set them again in Budget management." : "Choose whole months to compare with monthly budgets."}</p> : budgets.rows.length === 0 && !budgets.target ? <p className="text-sm text-fg-muted">No budgets yet. Set monthly limits for the categories you want to watch.</p> : (
            <ul className="flex flex-col gap-3">
              {budgets.target ? (
                <li className="flex flex-col gap-1">
                  <span className="flex items-baseline justify-between gap-2 text-sm"><b className="font-medium">Revenue target</b><StatusPill tone={budgets.target.met ? "success" : "info"}>{budgets.target.met ? "Reached" : `${percentFromBp(budgets.target.shareBp)} of target`}</StatusPill></span>
                  <Progress shareBp={budgets.target.shareBp} tone={budgets.target.met ? "positive" : "result"} label="Revenue target progress" />
                  <span className="text-xs text-fg-muted">{m(budgets.target.actualCents)} of {m(budgets.target.targetCents)}</span>
                </li>
              ) : null}
              {budgets.rows.map((b) => (
                <li key={b.categoryKey} className="flex flex-col gap-1">
                  <span className="flex items-baseline justify-between gap-2 text-sm"><b className="font-medium">{b.label}</b><StatusPill tone={BUDGET_TONE[b.status]}>{BUDGET_STATUS_TEXT[b.status]}</StatusPill></span>
                  <Progress shareBp={b.shareBp} tone={STATUS_DATA_TONE[BUDGET_TONE[b.status]]} label={`${b.label} budget used`} />
                  <span className="flex justify-between text-xs text-fg-muted"><span>{m(b.spentCents)} of {m(b.limitCents)}</span><span>{m(Math.abs(b.limitCents - b.spentCents))} {b.spentCents > b.limitCents ? "over" : "left"}</span></span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Panel title="Studio activity" aside="Selected period">
          <dl className="grid grid-cols-2 gap-3 text-sm">
            <div><dt className="text-xs text-fg-muted">Paid or waived visits</dt><dd className="text-lg font-semibold tabular-nums">{o.visits ?? "Not available"}</dd></div>
            <div><dt className="text-xs text-fg-muted">Average per paid or waived visit</dt><dd className="text-lg font-semibold tabular-nums">{o.averageVisitCents === null ? "Not available" : m(o.averageVisitCents)}</dd></div>
            <div><dt className="text-xs text-fg-muted">Equipment bought</dt><dd className="text-lg font-semibold tabular-nums">{m(c.equipmentCents)}</dd></div>
            <div><dt className="text-xs text-fg-muted">{inclusive ? "Surplus share" : "Operating margin"}</dt><dd className="text-lg font-semibold tabular-nums">{c.marginBp === null ? "Not available" : percentFromBp(c.marginBp)}</dd></div>
            {c.depositsCents ? <div className="col-span-2"><dt className="text-xs text-fg-muted">Refundable deposits paid (not an expense)</dt><dd className="font-semibold tabular-nums">{m(c.depositsCents)}</dd></div> : null}
          </dl>
          {multi && o.byPractitioner.length > 1 ? (
            <ul className="flex flex-col gap-1 border-t border-line pt-3 text-sm">
              {o.byPractitioner.map((x) => <li key={x.key}><button type="button" onClick={() => onDrill({ kind: "income", ...period, practitioner: x.key, source: "hone" }, x.name, x.cents)} className={cx("flex min-h-[44px] w-full items-center justify-between rounded-md hover:bg-surface-sunken pointer-fine:min-h-0", FOCUS_RING)}><span>{x.name}</span><b className="tabular-nums">{m(x.cents)}</b></button></li>)}
            </ul>
          ) : null}
        </Panel>
      </div>
    </div>
  );
}
