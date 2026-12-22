"use client";

import { useState, type ReactNode } from "react";

import { seriesTone } from "@/components/ui/data-tone";
import { Explain } from "@/components/ui/explain";
import { fieldControlClass } from "@/components/ui/field";
import { Panel } from "@/components/ui/panel";
import { Progress } from "@/components/ui/progress";
import { RankBars } from "@/components/ui/rank-bars";
import { SegmentedControl } from "@/components/ui/segmented-control";
import type { DrillQuery } from "@/lib/practice-finance/drill";
import { money, shortDate } from "@/lib/practice-finance/format";
import { HOURLY_LABEL, type Assumptions, type Metric, type ModalityKey, type Profitability, type RankRow } from "@/lib/practice-finance/profitability";

import { BasisBadge } from "./basis-badge";
import { Notice } from "./bits";

function MetricCard({ title, metric, value, sub }: { title: string; metric: Metric<unknown>; value: string; sub?: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5 rounded-xl border border-line bg-surface p-4">
      <span className="flex items-start justify-between gap-2 text-xs text-fg-muted"><span>{title}</span><BasisBadge basis={metric.basis} /></span>
      <b className="text-2xl font-semibold tabular-nums tracking-tight">{metric.value === null ? "Not available" : value}</b>
      {metric.unavailable ? <span className="text-xs text-fg-muted">{metric.unavailable}</span> : sub ? <span className="text-xs text-fg-muted">{sub}</span> : null}
      <Explain>{metric.explain}</Explain>
    </div>
  );
}

export function ProfitabilityPanel({ p, currency, assumptions, onAssumptions, onDrill, period }: {
  p: Profitability;
  currency: string;
  assumptions: Assumptions;
  onAssumptions: (a: Assumptions) => void;
  onDrill: (q: DrillQuery, title: string, total: number) => void;
  period: { start: string; end: string };
}) {
  const [basis, setBasis] = useState<"total" | "hour">("total");
  const perHour = basis === "hour";
  const m = (x: number) => money(x, currency);
  const rank = (rows: readonly RankRow[]) =>
    rows.map((r) => ({
      key: r.key, label: r.label,
      value: perHour ? (r.minutes ? Math.round((r.cents * 60) / r.minutes) : null) : r.cents,
      sub: `${r.visits} visit${r.visits === 1 ? "" : "s"} · ${r.minutes === null ? "Treatment time unavailable" : (r.minutes / 60).toFixed(1) + " treatment hours"}${r.multiplexCents ? ` · MultiPlex ${m(r.multiplexCents)}` : ""}`,
    })).sort((a, b) => a.value === null ? (b.value === null ? 0 : 1) : b.value === null ? -1 : b.value - a.value)
      .map((r, i) => ({ ...r, tone: r.value !== null && r.value < 0 ? ("negative" as const) : seriesTone(i) }));
  const be = p.breakEven.value;
  const eq = p.equipment.value;
  const cn = p.cancellations.value;
  const profitWord = p.taxSeparated ? "Profit" : "Cash surplus";

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
        <BasisBadge basis="actual" /> from your records <BasisBadge basis="estimate" /> calculated with stated rules <BasisBadge basis="assumption" /> uses a setting you choose
      </div>
      {!p.taxSeparated ? <Notice tone="warning">Sales tax isn&apos;t separated on every payment in this period, so hourly figures include any tax collected.</Notice> : null}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <MetricCard title={HOURLY_LABEL} metric={p.revenuePerTreatmentHour} value={m(p.revenuePerTreatmentHour.value ?? 0)} />
        <MetricCard title={`${profitWord} per billable hour`} metric={p.profitPerBillableHour} value={m(p.profitPerBillableHour.value ?? 0)} sub="After operating costs and processing fees" />
        <MetricCard title="Consumables per appointment" metric={p.consumablesPerAppointment} value={m(p.consumablesPerAppointment.value ?? 0)} sub="Bought, not measured use. Paid or waived visits only" />
      </div>

      <Panel title="Break-even appointments" aside={<BasisBadge basis="estimate" />}>
        {be ? (
          <>
            <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
              <b className="text-lg">{be.visitsActual} paid or waived visits</b>
              <span className={be.visitsActual >= be.visitsNeeded ? "text-success-fg" : "text-danger-fg"}>{be.visitsActual >= be.visitsNeeded ? `${be.visitsActual - be.visitsNeeded} above break-even` : `${be.visitsNeeded - be.visitsActual} more needed`}</span>
            </div>
            <Progress shareBp={(be.visitsActual * 10_000) / Math.max(1, be.visitsNeeded)} tone={be.visitsActual >= be.visitsNeeded ? "positive" : be.visitsActual >= be.visitsNeeded * 0.8 ? "attention" : "negative"} label="Visits against break-even" />
            <p className="text-sm text-fg-muted">Break-even is about {be.visitsNeeded} visits{be.months && be.months > 1 ? ` over these ${be.months} months, or ${Math.ceil(be.visitsNeeded / be.months)} a month` : " for this period"}. Fixed costs are {m(be.fixedCents)} and each visit leaves {m(be.contributionPerVisitCents)} toward them.</p>
          </>
        ) : <p className="text-sm text-fg-muted">{p.breakEven.unavailable}</p>}
        <Explain>{p.breakEven.explain}</Explain>
      </Panel>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">Where revenue comes from</h2>
        <SegmentedControl kind="buttons" compact label="Show totals or per hour" value={basis} onChange={setBasis} items={[{ key: "total", label: "Total" }, { key: "hour", label: "Per hour" }]} />
      </div>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Panel title="By treatment modality" aside={<BasisBadge basis="actual" />}>
          {p.byModality.value ? <RankBars rows={rank(p.byModality.value)} format={m} unit={perHour ? " an hour" : ""} onPick={(key) => onDrill({ kind: "income", ...period, modality: key as ModalityKey, source: "hone" }, p.byModality.value!.find((r) => r.key === key)?.label ?? "Visits", p.byModality.value!.find((r) => r.key === key)?.cents ?? 0)} /> : <p className="text-sm text-fg-muted">{p.byModality.unavailable ?? "Not available."}</p>}
          <Explain>{p.byModality.explain}</Explain>
        </Panel>
        <Panel title="By practitioner" aside={<BasisBadge basis="actual" />}>
          {p.byPractitioner.value ? <RankBars rows={rank(p.byPractitioner.value)} format={m} unit={perHour ? " an hour" : ""} onPick={(key) => onDrill({ kind: "income", ...period, practitioner: key, source: "hone" }, p.byPractitioner.value!.find((r) => r.key === key)?.label ?? "Practitioner", p.byPractitioner.value!.find((r) => r.key === key)?.cents ?? 0)} /> : <p className="text-sm text-fg-muted">{p.byPractitioner.unavailable ?? "Not available."}</p>}
          <Explain>{p.byPractitioner.explain}</Explain>
        </Panel>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Panel title="Equipment investment" aside={<BasisBadge basis="assumption" />}>
          {eq && eq.items.length ? (
            <>
              <dl className="grid grid-cols-2 gap-2 text-sm">
                <dt className="text-fg-muted">Equipment bought</dt><dd className="text-right font-semibold tabular-nums">{m(eq.purchasesCents)}</dd>
                <dt className="text-fg-muted">Studio {profitWord.toLowerCase()} since {eq.firstDate ? shortDate(eq.firstDate) : "then"}</dt><dd className="text-right font-semibold tabular-nums">{eq.surplusSinceFirstCents === null ? "Not available" : m(eq.surplusSinceFirstCents)}</dd>
              </dl>
              <div className="rounded-lg bg-surface-sunken p-3 text-sm">
                <p className="font-medium">What-if: set aside {eq.reservePercent}% of money collected since the first purchase</p>
                {eq.reserveCents === null ? (
                  <p>Set-aside unavailable because revenue since the first purchase is incomplete.</p>
                ) : <>
                  <p className="tabular-nums">{m(eq.reserveCents)} toward {m(eq.purchasesCents)} ({Math.min(100, Math.floor((eq.reserveCents * 100) / Math.max(1, eq.purchasesCents)))}%)</p>
                  <Progress shareBp={(eq.reserveCents * 10_000) / Math.max(1, eq.purchasesCents)} tone="comparison" label="Set-aside toward equipment" />
                </>}
                <label className="mt-2 flex items-center gap-2 text-xs">Share to set aside
                  <input type="range" min={0} max={25} value={assumptions.reservePercent} onChange={(e) => onAssumptions({ ...assumptions, reservePercent: Number(e.target.value) })} className="flex-1" aria-label="Share of collections to set aside" />
                </label>
              </div>
              <ul className="flex flex-col text-xs text-fg-muted">{eq.items.map((g, i) => <li key={i} className="flex justify-between"><span>{shortDate(g.date)} · {g.label}</span><span className="tabular-nums">{m(g.cents)}</span></li>)}</ul>
            </>
          ) : <p className="text-sm text-fg-muted">{p.equipment.unavailable}</p>}
          <Explain>{p.equipment.explain}</Explain>
        </Panel>

        <Panel title="Cancellations and no-shows" aside={<BasisBadge basis="estimate" />}>
          {cn ? (
            <>
              <b className="text-2xl tabular-nums">{m(cn.lostEstimateCents)}</b>
              <p className="text-xs text-fg-muted">Estimated earnings lost from {cn.unrecoveredMinutes} booked minute{cn.unrecoveredMinutes === 1 ? "" : "s"} that weren&apos;t filled again</p>
              <dl className="grid grid-cols-2 gap-1 text-sm">
                <dt className="text-fg-muted">No-shows</dt><dd className="text-right tabular-nums">{cn.noShows}</dd>
                <dt className="text-fg-muted">Late cancellations</dt><dd className="text-right tabular-nums">{cn.lateCancels}</dd>
                <dt className="text-fg-muted">Minutes filled again</dt><dd className="text-right tabular-nums">{cn.recoveredMinutes} of {cn.bookedMinutes}</dd>
                <dt className="text-fg-muted">Fully, partly, not filled</dt><dd className="text-right tabular-nums">{cn.refilled}, {cn.partlyRefilled}, {cn.unfilled}</dd>
                <dt className="text-fg-muted">Fees collected</dt><dd className="text-right tabular-nums">{m(cn.feesCollectedCents)}</dd>
                <dt className="text-fg-muted">Earlier cancellations, not counted</dt><dd className="text-right tabular-nums">{cn.earlyCancels}</dd>
              </dl>
              {!cn.feesMatch ? <p className="text-xs text-warning-fg">Fee charges ({m(cn.feesChargedCents)}) don&apos;t match the fees in Statements ({m(cn.feesCollectedCents)}). Statements are used, since they include refunds. Check Statements for a fee that was refunded or not recorded.</p> : null}
              <label className="flex items-center gap-2 text-xs">Count cancellations made less than
                <select value={assumptions.lateCancelHours} onChange={(e) => onAssumptions({ ...assumptions, lateCancelHours: Number(e.target.value) })} className={fieldControlClass({ className: "w-auto" })} aria-label="Late cancellation window">
                  {[24, 48, 72].map((h) => <option key={h} value={h}>{h} hours</option>)}
                </select>
                before the visit
              </label>
            </>
          ) : <p className="text-sm text-fg-muted">{p.cancellations.unavailable ?? "Not available."}</p>}
          <Explain>{p.cancellations.explain}</Explain>
        </Panel>
      </div>
    </div>
  );
}
