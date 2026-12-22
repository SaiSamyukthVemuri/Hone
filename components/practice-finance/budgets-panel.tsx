"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { fieldControlClass, FieldLabel } from "@/components/ui/field";
import { monthlyLimits, parseBudgetAmount, type BudgetPlan } from "@/lib/practice-finance/budgets";
import { pickableCategories, type CategorySet } from "@/lib/practice-finance/categories";
import { decimal } from "@/lib/practice-finance/format";

import type { PracticeFinanceApi } from "./api";
import { Notice } from "./bits";
import { Panel } from "@/components/ui/panel";

export function BudgetsPanel({ api, plan, categories, currency, onSaved }: { api: PracticeFinanceApi; plan: BudgetPlan; categories: CategorySet; currency: string; onSaved: (p: BudgetPlan) => void }) {
  const ops = pickableCategories(categories).filter((c) => c.kind === "operating");
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries([...monthlyLimits(plan, categories)].map(([key, cents]) => [key, decimal(cents)])));
  const [target, setTarget] = useState(plan.revenueTargetMonthlyCents ? decimal(plan.revenueTargetMonthlyCents) : "");
  const [msg, setMsg] = useState<{ tone: "info" | "warning"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  async function save() {
    const monthly = [...monthlyLimits(plan, categories)]
      .filter(([key]) => !ops.some((c) => c.key === key))
      .map(([categoryKey, cents]) => ({ categoryKey, cents }));
    for (const c of ops) {
      const v = parseBudgetAmount(values[c.key] ?? "");
      if (v === "invalid") { setMsg({ tone: "warning", text: `Check the budget for ${c.label}.` }); return; }
      if (v !== null) monthly.push({ categoryKey: c.key, cents: v });
    }
    const t = parseBudgetAmount(target);
    if (t === "invalid") { setMsg({ tone: "warning", text: "Check the revenue target." }); return; }
    const next = { monthly, revenueTargetMonthlyCents: t };
    setBusy(true);
    const r = await api.saveBudgets(next);
    setBusy(false);
    if (!r.ok) { setMsg({ tone: "warning", text: r.message }); return; }
    onSaved(next);
    setMsg({ tone: "info", text: "Budgets saved." });
  }
  return (
    <div className="flex max-w-[760px] flex-col gap-4">
      <p className="text-sm text-fg-muted">Set a monthly limit for the categories you want to watch. Leave the rest blank. Bars turn yellow at 80% and red when you go over.</p>
      <Panel title="Revenue target">
        <FieldLabel label={`Monthly money in (${currency})`} hint="Compared with money in on the Overview for whole months.">
          <input inputMode="decimal" value={target} onChange={(e) => setTarget(e.target.value)} placeholder="For example, 12000" className={fieldControlClass({ className: "max-w-[220px]" })} />
        </FieldLabel>
      </Panel>
      <Panel title="Monthly spending limits">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {ops.map((c) => (
            <FieldLabel key={c.key} label={c.label}>
              <input inputMode="decimal" value={values[c.key] ?? ""} onChange={(e) => setValues({ ...values, [c.key]: e.target.value })} placeholder="No limit" className={fieldControlClass()} />
            </FieldLabel>
          ))}
        </div>
      </Panel>
      {msg ? <Notice tone={msg.tone}>{msg.text}</Notice> : null}
      <div><Button variant="primary" pending={busy} busyLabel="Saving" onClick={() => void save()}>Save budgets</Button></div>
    </div>
  );
}
