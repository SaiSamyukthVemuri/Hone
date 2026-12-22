"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { cx, FOCUS_RING, UI_TRANSITION } from "@/components/ui/control-base";
import { EmptyState } from "@/components/ui/empty-state";
import { StatusPill } from "@/components/ui/status-pill";
import { categoryFor, KIND_LABEL, type CategorySet } from "@/lib/practice-finance/categories";
import { kindsChange, MAX_RULE_CHANGES, type PlannedChange, type RuleChange } from "@/lib/practice-finance/category-rules";
import { money, shortDate } from "@/lib/practice-finance/format";
import { currencyLabel } from "@/lib/practice-finance/money-text";

import { Notice } from "./bits";

export function CategoryRulesPreview({ changes, splitCount, categories, currency, pending, onBack, onApply }: {
  changes: readonly PlannedChange[]; splitCount: number; categories: CategorySet; currency: string; pending: boolean; onBack: () => void; onApply: (changes: readonly RuleChange[]) => void;
}) {
  const [left, setLeft] = useState<ReadonlySet<string>>(() => new Set(changes.filter((c) => c.hold).map((c) => c.expenseId)));
  const rows = changes.slice(0, MAX_RULE_CHANGES);
  const chosen = rows.filter((c) => !left.has(c.expenseId));
  const kinds = kindsChange(chosen, categories);
  const label = (key: string) => categoryFor(key, categories).label;
  const toggle = (id: string) => setLeft((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const amount = (c: PlannedChange) => (c.expense.currency.toUpperCase() === currency.toUpperCase() ? money(c.expense.totalCents, currency) : `${c.expense.totalCents < 0 ? "-" : ""}${currencyLabel(c.expense.currency)}${(Math.abs(c.expense.totalCents) / 100).toFixed(2)}`);

  if (rows.length === 0) return <EmptyState title="Nothing to move." description="Every matching expense is already in the right category." action={<Button onClick={onBack}>Back to rules</Button>} />;
  return (
    <section aria-label="Preview" className="flex flex-col gap-3">
      <div>
        <h3 className="text-base font-semibold">Check before moving</h3>
        <p className="text-sm text-fg-muted">Only the category changes. Amounts, tax and dates stay the same. Reports for past months will show the new category.</p>
      </div>
      {changes.length > rows.length ? <Notice>Showing the newest {rows.length} of {changes.length}. Move these, then preview the rest.</Notice> : null}
      {splitCount ? <p className="text-sm text-fg-muted">{splitCount} split receipt{splitCount === 1 ? " stays" : "s stay"} as {splitCount === 1 ? "it is" : "they are"}.</p> : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p aria-live="polite" className="text-sm font-medium">{chosen.length} of {rows.length} selected</p>
        <Button size="sm" variant="quiet" disabled={pending} onClick={() => setLeft(chosen.length === rows.length ? new Set(rows.map((c) => c.expenseId)) : new Set())}>{chosen.length === rows.length ? "Clear all" : "Select all"}</Button>
      </div>
      <ul className="flex flex-col divide-y divide-line rounded-lg border border-line">
        {rows.map((c) => (
          <li key={c.expenseId}>
            <label className={cx("flex min-h-[44px] cursor-pointer items-center gap-3 px-3 py-2.5 hover:bg-surface-sunken", UI_TRANSITION)}>
              <input type="checkbox" checked={!left.has(c.expenseId)} disabled={pending} onChange={() => toggle(c.expenseId)} className={cx("h-5 w-5 shrink-0", FOCUS_RING)} />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="flex items-baseline justify-between gap-3 text-sm"><b className="min-w-0 truncate font-medium">{c.expense.vendor}</b><span className="shrink-0 tabular-nums">{amount(c)}</span></span>
                <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-fg-muted">
                  <span>{shortDate(c.expense.incurredOn)}</span>
                  <span>{label(c.from)} <span aria-hidden="true">→</span><span className="sr-only">to</span> <b className="font-medium text-fg">{label(c.to)}</b></span>
                  {c.hold === "owner" ? <StatusPill tone="info">You chose {label(c.from)}</StatusPill> : c.hold === "kind" ? <StatusPill tone="info">{KIND_LABEL[categoryFor(c.from, categories).kind]}</StatusPill> : c.hold === "unsure" ? <StatusPill tone="info">Check this one</StatusPill> : null}
                </span>
              </span>
            </label>
          </li>
        ))}
      </ul>
      {kinds ? <Notice tone="warning">{kinds === 1 ? "1 selected expense moves" : `${kinds} selected expenses move`} between operating costs, equipment and deposits, so your profit figures will change.</Notice> : null}
      <div className="sticky bottom-[calc(-1.25rem-env(safe-area-inset-bottom))] flex flex-wrap gap-2 border-t border-line bg-surface pt-3 pb-[calc(1.25rem+env(safe-area-inset-bottom))]">
        <Button variant="primary" pending={pending} busyLabel="Moving" disabled={chosen.length === 0} onClick={() => onApply(chosen.map(({ expenseId, from, to }) => ({ expenseId, from, to })))}>{chosen.length ? `Move ${chosen.length} expense${chosen.length === 1 ? "" : "s"}` : "Select expenses to move"}</Button>
        <Button disabled={pending} onClick={onBack}>Back</Button>
      </div>
    </section>
  );
}
