"use client";

import { useState } from "react";

import { cx, FOCUS_RING } from "@/components/ui/control-base";
import { money, monthLabel, percentFromBp } from "@/lib/practice-finance/format";
import type { PnlColumn, ProfitAndLoss } from "@/lib/practice-finance/profit-and-loss";

import { Notice } from "./bits";

type Row = { label: string; pick: (c: PnlColumn) => string; strong?: boolean; indent?: boolean };

export function ProfitLossPanel({ pnl, lastYear, taxLabel }: { pnl: ProfitAndLoss; lastYear: ProfitAndLoss | null; taxLabel: string }) {
  const [monthly, setMonthly] = useState(pnl.months.length > 1 && pnl.months.length <= 12);
  const cur = pnl.currency;
  const cats = new Map<string, string>();
  for (const c of [...pnl.months, pnl.total]) for (const l of c.operating) cats.set(l.key, l.label);
  const rows: Row[] = [
    { label: "Collected for treatments", pick: (c) => money(c.grossCollectedCents, cur) },
    { label: "Refunds", pick: (c) => money(-c.refundsCents, cur), indent: true },
    ...(pnl.total.taxCollectedCents !== null ? [{ label: `${taxLabel} collected`, pick: (c: PnlColumn) => money(-(c.taxCollectedCents ?? 0), cur), indent: true }] : []),
    { label: "Net revenue", pick: (c) => money(c.netRevenueCents, cur), strong: true },
    ...[...cats.entries()].map(([key, label]) => ({ label, indent: true, pick: (c: PnlColumn) => money(-(c.operating.find((l) => l.key === key)?.cents ?? 0), cur) })),
    { label: "Operating expenses", pick: (c) => money(-c.operatingTotalCents, cur), strong: true },
    { label: "Payment processing fees", pick: (c) => money(-c.processingFeesCents, cur) },
    { label: "Estimated operating profit", pick: (c) => money(c.estimatedProfitCents, cur), strong: true },
    { label: "Profit margin", pick: (c) => percentFromBp(c.marginBp) || "None" },
  ];
  const cols = monthly ? [...pnl.months, pnl.total] : [pnl.total];
  const ly = lastYear?.total;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-fg-muted">Cash basis: money counts when it was collected or paid.</p>
        {pnl.months.length > 1 ? (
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
                <th key={c.month} scope="col" className="px-3 py-2 text-right font-medium">{c.month === "total" ? "Total" : monthLabel(c.month)}</th>
              ))}
              {ly ? <th scope="col" className="px-3 py-2 text-right font-medium text-fg-muted">Same period last year</th> : null}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.label} className={cx("border-t border-line", r.strong && "font-semibold")}>
                <th scope="row" className={cx("sticky left-0 bg-surface px-3 py-2 text-left font-[inherit]", r.indent && "pl-6 font-normal text-fg-muted")}>{r.label}</th>
                {cols.map((c) => (
                  <td key={c.month} className="px-3 py-2 text-right tabular-nums">{r.pick(c)}</td>
                ))}
                {ly ? <td className="px-3 py-2 text-right tabular-nums text-fg-muted">{r.pick(ly)}</td> : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="rounded-lg border border-line bg-surface-sunken px-4 py-3 text-sm">
          <p className="font-medium">Equipment bought: {money(pnl.total.equipmentCents, cur)}</p>
          <p className="mt-1 text-xs text-fg-muted">Machines and furniture are listed here, not in operating expenses. Your accountant decides how to write them off.</p>
        </div>
        <div className="rounded-lg border border-line bg-surface-sunken px-4 py-3 text-sm">
          <p className="font-medium">{taxLabel} paid on purchases: {money(pnl.total.taxPaidOnPurchasesCents, cur)}</p>
          <p className="mt-1 text-xs text-fg-muted">Tax you marked as recoverable is left out of costs. Whether you can claim it depends on your registration.</p>
        </div>
      </div>
      {pnl.total.revenueIncludesTax ? (
        <Notice>Revenue includes any {taxLabel} collected. Hone will separate it once tax reporting is ready.</Notice>
      ) : null}
    </div>
  );
}
