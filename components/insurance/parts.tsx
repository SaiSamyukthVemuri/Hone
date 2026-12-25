import type { ReactNode } from "react";

import { moneyLabel } from "@/lib/insurance/input";
import type { VisitSplit } from "@/lib/insurance/claims";

export const BOX = "rounded-lg border border-line bg-surface";
export function Section({ title, children, testId, aside }: { title: string; children: ReactNode; testId?: string; aside?: ReactNode }) {
  return (
    <section className={`${BOX} flex flex-col gap-4 p-5 text-sm`} data-testid={testId}>
      <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-base font-medium text-fg">{title}</h2>{aside}</div>
      {children}
    </section>
  );
}
export function Facts({ rows }: { rows: readonly (readonly [string, ReactNode])[] }) {
  return <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-2">{rows.filter(([, v]) => v !== null && v !== undefined && v !== "").map(([k, v]) => <div key={k} className="flex flex-wrap justify-between gap-x-4"><dt className="text-fg-muted">{k}</dt><dd className="text-right break-words text-fg tabular-nums">{v}</dd></div>)}</dl>;
}
export function MoneyFacts({ split, currency }: { split: VisitSplit; currency: string }) {
  const m = (n: number) => moneyLabel(n, currency);
  const some = (n: number) => (n > 0 ? m(n) : null);
  return <Facts rows={[["Charge", m(split.charge)], ["Paid by the client", m(split.client)], ["Paid by the insurer", m(split.insurer)], ["Written off", some(split.writtenOff)], ["Client owes", some(split.clientOwes)], ["Waiting for the insurer", some(split.waiting)], ["Not assigned to anyone", some(split.unassigned)], ["Extra from the insurer, to review", some(split.credit)], ["Still open", m(split.open)]]} />;
}
