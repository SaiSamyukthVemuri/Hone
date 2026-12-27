"use client";

import { useState } from "react";

import { cx, FOCUS_RING } from "@/components/ui/control-base";
import type { DrillQuery } from "@/lib/practice-finance/drill";
import { columnLabel, money, monthLabel, percentFromBp, rangeText } from "@/lib/practice-finance/format";
import { sameLastYear } from "@/lib/practice-finance/period";
import { BOTTOM_LINE_LABEL, type PnlColumn, type ProfitAndLossResult } from "@/lib/practice-finance/profit-and-loss";
import { FEE_TAX_KEY, FEE_TAX_LABEL, feeText, HONE_FEE_KEY, HONE_FEE_LABEL, honeMissing, NET_AFTER_FEES_LABEL, RECORDED_FEE_KEY, RECORDED_FEE_LABEL, STRIPE_FEE_KEY, STRIPE_FEE_LABEL, stripeMissing, type MissingFees, type PeriodFees } from "@/lib/practice-finance/stripe-fees";

import { Notice } from "./bits";
import { PeriodRefused } from "./period-refused";

type Row = { label: string; pick: (c: PnlColumn) => string; strong?: boolean; indent?: boolean; drill?: (c: PnlColumn) => { q: DrillQuery; total: number } | null };

export function ProfitLossPanel({ result, elapsed, lastYear: ly, knownWholeOnly = [], taxLabel, onDrill }: { result: ProfitAndLossResult; elapsed: PnlColumn | null; lastYear: PnlColumn | null; knownWholeOnly?: readonly string[]; taxLabel: string; onDrill?: (q: DrillQuery, title: string, total: number) => void }) {
  const [monthly, setMonthly] = useState(true);
  if (!result.ok) return <PeriodRefused reason={result.reason} months={result.months} />;
  const pnl = result;
  const taxInclusive = pnl.total.bottomLineKind === "cash_surplus_tax_inclusive";
  const cur = pnl.currency;
  const cats = new Map<string, string>();
  for (const c of [...pnl.columns, pnl.total]) for (const l of c.operating) cats.set(l.key, l.label);
  const ext = new Map<string, string>();
  for (const c of [...pnl.columns, pnl.total]) for (const l of c.externalIncome) ext.set(l.key, l.label);
  const feeRow = (label: string, key: string, cents: (c: PnlColumn) => number, missing?: (f: PeriodFees) => MissingFees): Row => {
    const pick = (c: PnlColumn) => {
      if (!c.paymentFees && key !== RECORDED_FEE_KEY) return "Not used";
      const shown = money(-cents(c), cur);
      return missing ? feeText(cents(c), missing(c.paymentFees!), shown) : shown;
    };
    return {
      label, indent: true, pick,
      drill: (c) => (cents(c) === 0 && pick(c) !== money(0, cur) ? null : { q: { kind: "spending", start: c.start, end: c.end, categoryKey: key }, total: cents(c) }),
    };
  };
  const shown = [...pnl.columns, pnl.total, ...(ly ? [ly] : [])];
  const automatic = pnl.total.paymentFees !== null;
  const feeRows: Row[] = [
    feeRow(STRIPE_FEE_LABEL, STRIPE_FEE_KEY, (c) => c.paymentFees?.stripeCents ?? 0, stripeMissing),
    ...(shown.some((c) => c.paymentFees?.honeCount) ? [feeRow(HONE_FEE_LABEL, HONE_FEE_KEY, (c) => c.paymentFees?.honeCents ?? 0, honeMissing)] : []),
    ...(shown.some((c) => c.paymentFees?.taxCents) ? [feeRow(FEE_TAX_LABEL, FEE_TAX_KEY, (c) => c.paymentFees?.taxCents ?? 0)] : []),
    ...(shown.some((c) => c.recordedFeesCents) ? [feeRow(RECORDED_FEE_LABEL, RECORDED_FEE_KEY, (c) => c.recordedFeesCents)] : []),
    { label: NET_AFTER_FEES_LABEL, pick: (c) => money(c.netAfterFeesCents, cur), strong: true },
  ];
  const rows: Row[] = [
    { label: "Collected for treatments", pick: (c) => money(c.grossCollectedCents, cur), drill: (c) => ({ q: { kind: "income", start: c.start, end: c.end, source: "hone", gross: true }, total: c.grossCollectedCents }) },
    { label: "Refunds", pick: (c) => money(-c.refundsCents, cur), indent: true },
    ...[...ext.entries()].map(([key, label]) => ({ label: `${label}, recorded outside Hone`, pick: (c: PnlColumn) => money(c.externalIncome.find((l) => l.key === key)?.cents ?? 0, cur), drill: (c: PnlColumn) => ({ q: { kind: "income" as const, start: c.start, end: c.end, source: "external" as const, categoryKey: key, gross: true }, total: c.externalIncome.find((l) => l.key === key)?.cents ?? 0 }) })),
    ...(!taxInclusive ? [{ label: `${taxLabel} collected`, pick: (c: PnlColumn) => money(-(c.taxCollectedCents ?? 0), cur), indent: true }] : []),
    { label: taxInclusive ? `Net revenue, ${taxLabel} included` : "Net revenue", pick: (c) => money(c.netRevenueCents, cur), strong: true },
    ...(automatic ? feeRows : []),
    ...[...cats.entries()].map(([key, label]) => ({ label, indent: true, pick: (c: PnlColumn) => money(-(c.operating.find((l) => l.key === key)?.cents ?? 0), cur), drill: (c: PnlColumn) => ({ q: { kind: "spending" as const, start: c.start, end: c.end, categoryKey: key }, total: c.operating.find((l) => l.key === key)?.cents ?? 0 }) })),
    { label: "Operating expenses", pick: (c) => money(-c.operatingTotalCents, cur), strong: true },
    ...(automatic ? [] : [{ label: pnl.total.feeLabel ?? "Payment processing fees", pick: (c: PnlColumn) => money(-c.processingFeesCents, cur), drill: (c: PnlColumn) => ({ q: { kind: "spending" as const, start: c.start, end: c.end, categoryKey: "processing_fees" }, total: c.processingFeesCents }) }]),
    { label: taxInclusive ? `Cash surplus, ${taxLabel} included` : BOTTOM_LINE_LABEL.estimated_operating_profit, pick: (c) => money(c.bottomLineCents, cur), strong: true },
    { label: "Profit margin", pick: (c) => percentFromBp(c.marginBp) || "None" },
  ];
  const cols = monthly && pnl.columns.length > 1 ? [...pnl.columns, pnl.total] : [pnl.total];
  const upToToday = ly && elapsed && rows.some((r) => r.pick(elapsed) !== r.pick(pnl.total)) ? elapsed : null;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-fg-muted">Treatment money is dated by the visit, as on Statements. Expenses are dated by the receipt. Card disputes are not taken off. Check Stripe.</p>
        {pnl.columns.length > 1 ? (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={monthly} onChange={(e) => setMonthly(e.target.checked)} className={cx("h-5 w-5", FOCUS_RING)} />
            Show each month
          </label>
        ) : null}
      </div>
      <div className="overflow-x-auto rounded-lg border border-line">
        <table className="w-full min-w-[480px] border-collapse text-sm">
          <thead>
            <tr className="bg-surface-sunken text-left">
              <th scope="col" className="sticky left-0 bg-surface-sunken px-3 py-2 font-medium">Line</th>
              {cols.map((c) => (
                <th key={c.key} scope="col" className="px-3 py-2 text-right font-medium">{columnLabel(c)}</th>
              ))}
              {upToToday ? <th scope="col" className="px-3 py-2 text-right font-medium text-fg-muted">Up to today<span className="block text-xs font-normal">{rangeText(upToToday)}</span></th> : null}
              {ly ? <th scope="col" className="px-3 py-2 text-right font-medium text-fg-muted">{ly.end === sameLastYear(pnl.period).end ? "Same period last year" : "Same days last year"}<span className="block text-xs font-normal">{rangeText(ly)}</span></th> : null}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.label} className={cx("border-t border-line", r.strong && "font-semibold")}>
                <th scope="row" className={cx("sticky left-0 bg-surface px-3 py-2 text-left font-[inherit]", r.indent && "pl-6 font-normal text-fg-muted")}>{r.label}</th>
                {cols.map((c) => (
                  <td key={c.key} className="px-3 py-2 text-right tabular-nums">
                    {r.drill?.(c) && onDrill ? (
                      <button type="button" onClick={() => { const d = r.drill!(c)!; onDrill(d.q, `${r.label}, ${columnLabel(c)}`, d.total); }} className={cx("rounded-sm underline decoration-line-strong underline-offset-4 hover:decoration-fg", FOCUS_RING)} aria-label={`${r.label}, ${columnLabel(c)}: ${r.pick(c)}. Show transactions`}>{r.pick(c)}</button>
                    ) : r.pick(c)}
                  </td>
                ))}
                {upToToday ? <td className="px-3 py-2 text-right tabular-nums text-fg-muted">{r.pick(upToToday)}</td> : null}
                {ly ? <td className="px-3 py-2 text-right tabular-nums text-fg-muted">{r.pick(ly)}</td> : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {knownWholeOnly.length ? <p className="text-xs text-fg-muted">Last year isn&apos;t shown here, because revenue for {knownWholeOnly.map(monthLabel).join(", ")} is only known for the whole month.</p> : null}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-lg border border-line bg-surface-sunken px-4 py-3 text-sm">
          <p className="font-medium">Equipment bought: {money(pnl.total.equipmentCents, cur)}</p>
          <p className="mt-1 text-xs text-fg-muted">Machines and furniture are listed here, not in operating expenses. Your accountant decides how to write them off.</p>
        </div>
        <div className="rounded-lg border border-line bg-surface-sunken px-4 py-3 text-sm">
          <p className="font-medium">{taxLabel} paid on purchases: {money(pnl.total.taxPaidOnPurchasesCents, cur)}</p>
          <p className="mt-1 text-xs text-fg-muted">Tax you marked as recoverable is left out of costs. Whether you can claim it depends on your registration.</p>
        </div>
        <div className="rounded-lg border border-line bg-surface-sunken px-4 py-3 text-sm">
          <p className="font-medium">Refundable deposits paid: {money(pnl.total.depositsCents, cur)}</p>
          <p className="mt-1 text-xs text-fg-muted">Money you expect back, like a lease deposit. It isn&apos;t an expense, so it stays out of the totals above.</p>
        </div>
      </div>
      {taxInclusive ? (
        <Notice>Hone hasn&apos;t recorded {taxLabel} on every payment in this period, so revenue includes any {taxLabel} collected and the bottom line is a cash surplus, not an operating profit.</Notice>
      ) : null}
    </div>
  );
}
