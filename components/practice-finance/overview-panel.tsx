"use client";

import { Fragment, useState } from "react";

import { cx, CONTROL_MIN_TOUCH, FOCUS_RING } from "@/components/ui/control-base";
import { StatusPill } from "@/components/ui/status-pill";
import { BUDGET_STATUS_TEXT, type BudgetView } from "@/lib/practice-finance/budgets";
import type { DrillQuery } from "@/lib/practice-finance/drill";
import { money, monthLabel, percentFromBp, rangeText, shortDate } from "@/lib/practice-finance/format";
import type { Overview } from "@/lib/practice-finance/overview";
import { monthEnd } from "@/lib/practice-finance/period";
import type { Profitability } from "@/lib/practice-finance/profitability";
import { spendingCents } from "@/lib/practice-finance/profit-and-loss";
import { FEE_TAX_KEY, FEE_TAX_LABEL, feeText, HONE_FEE_KEY, HONE_FEE_LABEL, honeMissing, missingFeeNotes, NET_AFTER_FEES_LABEL, RECORDED_FEE_KEY, RECORDED_FEE_LABEL, STRIPE_FEE_KEY, STRIPE_FEE_LABEL, stripeMissing, uncheckedNote, undecidedNote } from "@/lib/practice-finance/stripe-fees";

import { Notice } from "./bits";
import { COLOR, Donut, Explain, Panel, Progress, SERIES, Sparkline, Trend, TrendChart } from "./charts";
import { PeriodRefused } from "./period-refused";

type Ok = Extract<Overview, { ok: true }>;

const BUDGET_COLOR = { on_track: COLOR.green, near_limit: COLOR.yellow, over: COLOR.red } as const;
const BUDGET_TONE = { on_track: "success", near_limit: "warning", over: "danger" } as const;

function Tile({ label, value, bp, goodWhenUp, series, color, onOpen }: { label: string; value: string; bp: number | null; goodWhenUp: boolean; series: ReadonlyArray<number | null>; color: string; onOpen?: () => void }) {
  return (
    <button type="button" onClick={onOpen} disabled={!onOpen} className={cx("flex min-w-0 flex-col gap-2 rounded-xl border border-line bg-surface p-4 text-left", onOpen ? "hover:bg-surface-sunken" : "", FOCUS_RING)}>
      <span className="flex items-center gap-2 text-xs text-fg-muted"><i className="inline-block h-2 w-2 rounded-full" style={{ background: color }} />{label}</span>
      <strong className="text-2xl font-semibold tabular-nums tracking-tight">{value}</strong>
      <span className="flex items-end justify-between gap-2"><Trend bp={bp} goodWhenUp={goodWhenUp} /><Sparkline values={series} color={color} label={`${label} over the last 12 months`} /></span>
    </button>
  );
}

export function OverviewPanel({
  overview, currency, taxLabel, multi, outstandingHref, profitability, budgets, onDrill, onGoProfitability, onGoBudgets, onGoFees, period,
}: {
  overview: Overview;
  currency: string;
  taxLabel: string;
  multi: boolean;
  outstandingHref: string | null;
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
  if (!overview.ok) return <PeriodRefused reason={overview.reason} months={overview.months} />;
  const o: Ok = overview;
  const c = o.current;
  const m = (x: number) => money(x, currency);
  const inclusive = c.bottomLineKind === "cash_surplus_tax_inclusive";
  const bottomLabel = inclusive ? "Cash surplus" : "Est. operating profit";
  const spend = spendingCents(c);
  const hasRefund = o.spending.some(x => x.cents < 0);
  const top = hasRefund ? o.spending : o.spending.slice(0, 5);
  const rest = o.spending.slice(top.length);
  const parts = [...top.map((x, i) => ({ ...x, color: SERIES[i % SERIES.length]! })), ...(rest.length ? [{ key: "__rest", label: "Remaining categories", cents: rest.reduce((a, x) => a + x.cents, 0), color: COLOR.grey }] : [])];
  const trendData = o.trend.map((t) => ({
    month: t.month, label: monthLabel(t.month),
    a: view === "net" ? t.bottomLineCents : t.revenueCents,
    b: view === "inout" ? (t.revenueCents === null ? null : t.expensesCents) : view === "yoy" ? t.lastYearRevenueCents : null,
  }));
  const series = view === "inout" ? [{ name: "Money in", color: COLOR.green }, { name: "Spending", color: COLOR.yellow }] : view === "net" ? [{ name: bottomLabel, color: COLOR.blue, negativeColor: COLOR.red }] : [{ name: "This year", color: COLOR.green }, { name: "Last year", color: COLOR.purple }];
  const running = o.trend.find((t) => t.lastYearRevenueCents !== null && (t.later || t.lastYear.end !== monthEnd(t.lastYear.end.slice(0, 7))));
  const later = running?.later;
  const runningNotes = running ? [
    running.lastYear.end !== monthEnd(running.lastYear.end.slice(0, 7)) ? `The ${monthLabel(running.lastYear.end.slice(0, 7))} bar covers ${rangeText(running.lastYear)}.` : "",
    !later ? "" : later.cents === null ? `${monthLabel(running.month)} is only known for the whole month, so its bar can include money dated after ${shortDate(later.after)}.` : `The ${monthLabel(running.month)} bar includes ${m(later.cents)} dated after ${shortDate(later.after)}.`,
  ].filter(Boolean).join(" ") : "";
  const p = profitability;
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

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Tile label="Money in" value={m(c.netRevenueCents)} bp={o.revenueChangeBp} goodWhenUp series={o.trend.map((t) => t.revenueCents)} color={COLOR.green} onOpen={() => onDrill({ kind: "income", ...period }, "Money in", c.netRevenueCents)} />
        <Tile label="Spending" value={m(spend)} bp={o.expensesChangeBp} goodWhenUp={false} series={o.trend.map((t) => (t.revenueCents === null ? null : t.expensesCents))} color={COLOR.yellow} onOpen={() => onDrill({ kind: "spending", ...period }, "Spending", spend)} />
        <Tile label={bottomLabel} value={m(c.bottomLineCents)} bp={o.bottomLineChangeBp} goodWhenUp series={o.trend.map((t) => t.bottomLineCents)} color={c.bottomLineCents < 0 ? COLOR.red : COLOR.blue} />
      </div>
      <p className="text-xs text-fg-muted">{o.compared && o.previous ? `Changes compare ${rangeText(o.compared.current)} with ${rangeText(o.compared.previous)}. ` : ""}{o.feesMissing ? "Spending and the result have no percentage, because the two periods don't both have card payment fees for every month. " : ""}Mini charts show the last 12 months. Equipment purchases and refundable deposits are kept out of spending.</p>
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
          <div><span className="block text-xs text-fg-muted">Revenue per treatment hour</span><b className="text-lg tabular-nums">{p.revenuePerTreatmentHour.value === null ? "Not available" : m(p.revenuePerTreatmentHour.value)}</b></div>
          <div><span className="block text-xs text-fg-muted">{inclusive ? "Cash surplus" : "Profit"} per billable hour</span><b className="text-lg tabular-nums">{p.profitPerBillableHour.value === null ? "Not available" : m(p.profitPerBillableHour.value)}</b></div>
          <div><span className="block text-xs text-fg-muted">Consumables bought per visit</span><b className="text-lg tabular-nums">{p.consumablesPerAppointment.value === null ? "Not available" : m(p.consumablesPerAppointment.value)}</b></div>
          <button type="button" onClick={onGoProfitability} className={cx("justify-self-start rounded-md px-3 text-sm font-medium underline underline-offset-4 sm:justify-self-end", CONTROL_MIN_TOUCH, FOCUS_RING)}>See profitability</button>
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1.4fr_1fr]">
        <Panel title="Last 12 months" aside={
          <span className="flex gap-1" role="group" aria-label="Chart view">
            {([["inout", "In and out"], ["net", "Result"], ["yoy", "Year over year"]] as const).map(([k, l]) => (
              <button key={k} type="button" aria-pressed={view === k} onClick={() => setView(k)} className={cx("rounded-md border px-2 py-1 text-xs", FOCUS_RING, view === k ? "border-accent bg-accent text-on-accent" : "border-line-strong text-fg")}>{l}</button>
            ))}
          </span>
        }>
          <TrendChart data={trendData} series={series} format={m} onPick={(month) => {
            const point = o.trend.find((t) => t.month === month);
            if (!point || point.revenueCents === null) return;
            onDrill({ kind: "income", start: `${month}-01`, end: monthEnd(month), taxSeparated: point.taxSeparated }, `Money in, ${monthLabel(month)}`, point.revenueCents);
          }} />
          {view === "yoy" ? (
            <>
              <p className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">{o.compared ? `${rangeText(o.compared.current)} against ${rangeText(o.compared.lastYear)}` : "This period against the same period last year"}: {o.revenueYoyBp === null ? "no figure to compare" : <Trend bp={o.revenueYoyBp} />}</p>
              {runningNotes ? <p className="text-xs text-fg-muted">{runningNotes}</p> : null}
            </>
          ) : null}
        </Panel>
        <Panel title="Spending by category" aside={m(spend)}>
          {hasRefund && <p className="text-xs text-fg-muted">The ring shows positive categories only. The total includes net refunds.</p>}
          <Donut
            parts={allCats ? o.spending.map((x, i) => ({ ...x, color: SERIES[i % SERIES.length]! })) : parts}
            total={spend} format={m} centerLabel="Total"
            onPick={(key) => (key === "__rest" ? setAllCats(true) : onDrill({ kind: "spending", ...period, categoryKey: key }, cat(key)?.label ?? "Spending", cat(key)?.cents ?? 0))}
          />
          {rest.length ? <button type="button" onClick={() => setAllCats(!allCats)} className={cx("self-start text-xs underline underline-offset-4", FOCUS_RING)}>{allCats ? "Show fewer" : `See all ${o.spending.length} categories`}</button> : null}
        </Panel>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Panel title="Money in by category">
          <ul className="flex flex-col gap-2">
            {o.income.map((x, i) => (
              <li key={x.key}>
                <button type="button" onClick={() => onDrill(x.key === "hone_statements" ? { kind: "income", ...period, source: "hone", treatmentsOnly: true } : x.key === "hone_fees" ? { kind: "income", ...period, source: "hone", modality: "fees" } : { kind: "income", ...period, source: "external", categoryKey: x.key.slice("external_".length) }, x.label, x.cents)} className={cx("flex w-full flex-col gap-1 rounded-md text-left hover:bg-surface-sunken", FOCUS_RING)}>
                  <span className="flex justify-between text-sm"><span>{x.label}</span><b className="tabular-nums">{m(x.cents)}</b></span>
                  <Progress shareBp={c.netRevenueCents > 0 ? (x.cents * 10_000) / c.netRevenueCents : 0} color={[COLOR.green, COLOR.blue, COLOR.purple][i % 3]!} label={`${x.label} share of money in`} />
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

        <Panel title="Budgets and target" aside={<button type="button" onClick={onGoBudgets} className={cx("underline underline-offset-4", FOCUS_RING)}>Edit</button>}>
          {!budgets.ok ? <p className="text-sm text-fg-muted">{budgets.reason === "currency" ? "Your budgets were set in another currency. Set them again in Budget management." : "Choose whole months to compare with monthly budgets."}</p> : budgets.rows.length === 0 && !budgets.target ? <p className="text-sm text-fg-muted">No budgets yet. Set monthly limits for the categories you want to watch.</p> : (
            <ul className="flex flex-col gap-3">
              {budgets.target ? (
                <li className="flex flex-col gap-1">
                  <span className="flex items-baseline justify-between gap-2 text-sm"><b className="font-medium">Revenue target</b><StatusPill tone={budgets.target.met ? "success" : "info"}>{budgets.target.met ? "Reached" : `${percentFromBp(budgets.target.shareBp)} of target`}</StatusPill></span>
                  <Progress shareBp={budgets.target.shareBp} color={budgets.target.met ? COLOR.green : COLOR.blue} label="Revenue target progress" />
                  <span className="text-xs text-fg-muted">{m(budgets.target.actualCents)} of {m(budgets.target.targetCents)}</span>
                </li>
              ) : null}
              {budgets.rows.map((b) => (
                <li key={b.categoryKey} className="flex flex-col gap-1">
                  <span className="flex items-baseline justify-between gap-2 text-sm"><b className="font-medium">{b.label}</b><StatusPill tone={BUDGET_TONE[b.status]}>{BUDGET_STATUS_TEXT[b.status]}</StatusPill></span>
                  <Progress shareBp={b.shareBp} color={BUDGET_COLOR[b.status]} label={`${b.label} budget used`} />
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
            <div><dt className="text-xs text-fg-muted">Paid visits</dt><dd className="text-lg font-semibold tabular-nums">{o.visits ?? "Not available"}</dd></div>
            <div><dt className="text-xs text-fg-muted">Average visit</dt><dd className="text-lg font-semibold tabular-nums">{o.averageVisitCents === null ? "Not available" : m(o.averageVisitCents)}</dd></div>
            <div><dt className="text-xs text-fg-muted">Equipment bought</dt><dd className="text-lg font-semibold tabular-nums">{m(c.equipmentCents)}</dd></div>
            <div><dt className="text-xs text-fg-muted">{inclusive ? "Surplus share" : "Operating margin"}</dt><dd className="text-lg font-semibold tabular-nums">{c.marginBp === null ? "Not available" : percentFromBp(c.marginBp)}</dd></div>
            {c.depositsCents ? <div className="col-span-2"><dt className="text-xs text-fg-muted">Refundable deposits paid (not an expense)</dt><dd className="font-semibold tabular-nums">{m(c.depositsCents)}</dd></div> : null}
          </dl>
          {multi && o.byPractitioner.length > 1 ? (
            <ul className="flex flex-col gap-1 border-t border-line pt-3 text-sm">
              {o.byPractitioner.map((x) => <li key={x.key}><button type="button" onClick={() => onDrill({ kind: "income", ...period, practitioner: x.key, source: "hone" }, x.name, x.cents)} className={cx("flex w-full justify-between rounded-md hover:bg-surface-sunken", FOCUS_RING)}><span>{x.name}</span><b className="tabular-nums">{m(x.cents)}</b></button></li>)}
            </ul>
          ) : null}
        </Panel>
        <Panel title="Outstanding payments">
          {outstandingHref ? <a href={outstandingHref} className="text-sm underline underline-offset-4">See balances still owed</a> : (
            <p className="text-sm text-fg-muted">Balances still owed will show here once Hone&apos;s Outstanding list is available. Until then, unpaid visits are not counted as money in.</p>
          )}
          <Explain summary="Why aren't unpaid balances counted?">Books uses money received, the same as Statements. Money owed is listed separately so it is never counted twice.</Explain>
        </Panel>
      </div>
    </div>
  );
}
