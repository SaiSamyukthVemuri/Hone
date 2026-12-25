import Link from "next/link";
import type { ReactNode } from "react";

import { formatLocalDateLabel } from "@/lib/booking/tz";
import { StatusPill } from "@/components/ui/status-pill";
import type { Entry, Source, Statement } from "@/lib/commissions/book";
import type { Currency } from "@/lib/commissions/money";
import { periodLabel, type Period } from "@/lib/commissions/periods";
import { COMMISSIONS_PATH, entrySteps, entryTitle, money } from "@/lib/commissions/words";

export type Fact = { label: string; value: string; strong?: boolean };

export function Totals({ facts, label }: { facts: readonly (Fact | false)[]; label: string }) {
  return (
    <dl aria-label={label} className="flex max-w-md flex-col gap-2 text-sm" data-testid="commission-totals">
      {facts.map((f) => f && (
        <div key={f.label} className="flex items-baseline justify-between gap-4">
          <dt className={f.strong ? "font-medium text-fg" : "text-fg-muted"}>{f.label}</dt>
          <dd className={`tabular-nums text-fg ${f.strong ? "text-xl font-semibold" : ""}`}>{f.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function More({ label, open, children }: { label: string; open?: boolean; children: ReactNode }) {
  return (
    <details open={open} className="group">
      <summary className="flex min-h-[44px] w-fit cursor-pointer list-none items-center gap-2 rounded-md text-sm font-medium text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent [&::-webkit-details-marker]:hidden">
        <span aria-hidden className="size-2 -rotate-45 border-r border-b border-current group-open:rotate-45" />
        {label}
      </summary>
      <div className="flex flex-col gap-4 pt-2 pb-2">{children}</div>
    </details>
  );
}

export function Section({ id, title, action, children }: { id: string; title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2 id={id} className="text-lg font-medium text-fg">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

export const TH = "px-4 py-2 text-left text-sm font-normal text-fg-muted";
export const TH_NUM = "px-4 py-2 text-right text-sm font-normal text-fg-muted";
export const TD = "px-4 py-3 text-left text-fg";
export const TD_NUM = "px-4 py-3 text-right tabular-nums text-fg";
export const TABLE = "w-full text-sm";
export const TABLE_BOX = "overflow-x-auto rounded-lg border border-line bg-surface";

// Security: `own` leaves out what would show a colleague's pay.
export function Entries({ entries, currency, own = false, serviceOf, extra, statements }: {
  entries: readonly Entry[]; currency: Currency; own?: boolean; serviceOf?: ReadonlyMap<string, string | null>; extra?: (e: Entry) => ReactNode; statements?: ReadonlyMap<string, Statement>;
}) {
  if (entries.length === 0) return <p className="text-sm text-fg-muted">Nothing in these dates.</p>;
  return (
    <ul className="divide-y divide-line rounded-lg border border-line bg-surface" data-testid="commission-entries">
      {entries.map((e) => {
        const service = e.visit ? serviceOf?.get(e.visit) ?? e.detail.service : null;
        const st = e.statement ? statements?.get(e.statement) : undefined;
        const steps = entrySteps(e, own);
        return (
          <li key={`${e.statement ?? "open"}${e.currency}${e.key}`} className="px-4 py-3 text-sm">
            <details>
              <summary className="flex min-h-[44px] cursor-pointer list-none flex-wrap items-center gap-x-4 gap-y-1 rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent [&::-webkit-details-marker]:hidden">
                <span className="w-28 shrink-0 text-fg-muted">{formatLocalDateLabel(e.on)}</span>
                <span className="min-w-0 flex-1 break-words text-fg">{entryTitle(e)}{service ? <span className="text-fg-muted">, {service}</span> : null}</span>
                {e.pending && <StatusPill tone="warning">Pending</StatusPill>}
                {st && <span className="text-fg-muted">{periodLabel({ start: st.period_start, end: st.period_end })} statement</span>}
                <span className="ml-auto w-24 text-right font-medium tabular-nums text-fg">{money(e.amount, currency)}</span>
              </summary>
              <div className="mt-2 flex flex-col gap-2 border-t border-line pt-2 text-fg-muted">
                {steps.length > 0 && <ol className="flex flex-col gap-0.5">{steps.map((s) => <li key={s}>{s}</li>)}</ol>}
                <p className="text-fg">{e.kind === "correction" && e.visit ? "Difference" : "Commission"}: <span className="tabular-nums">{money(e.amount, currency)}</span></p>
                {extra?.(e)}
              </div>
            </details>
          </li>
        );
      })}
    </ul>
  );
}

export function StatementStatus({ s }: { s: Statement }) {
  if (s.payment) return <StatusPill tone="success">Paid {formatLocalDateLabel(s.payment.paid_on)}</StatusPill>;
  if (s.due_cents > 0) return <StatusPill tone="warning">To pay</StatusPill>;
  return <span className="text-sm text-fg-muted">{s.due_cents < 0 ? (s.carried_into ? "Carried to a later statement" : "Comes off the next statement") : "Nothing to pay"}</span>;
}

export function StatementRows({ statements, names, base = `${COMMISSIONS_PATH}/statements` }: { statements: readonly Statement[]; names?: ReadonlyMap<string, string>; base?: string }) {
  if (statements.length === 0) return <p className="text-sm text-fg-muted">No statements yet.</p>;
  return (
    <ul className="divide-y divide-line rounded-lg border border-line bg-surface" data-testid="commission-statements">
      {statements.map((s) => (
        <li key={s.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2 text-sm">
          <Link href={`${base}/${s.id}`} className="inline-flex min-h-[44px] min-w-0 flex-1 items-center break-words font-medium text-fg underline">
            {names ? `${names.get(s.practitioner_id) ?? "Former practitioner"}, ` : ""}{periodLabel({ start: s.period_start, end: s.period_end })}
          </Link>
          <StatementStatus s={s} />
          <span className="w-24 text-right font-medium tabular-nums text-fg">{money(s.due_cents, s.currency)}</span>
        </li>
      ))}
    </ul>
  );
}

export function Unlinked({ list, currency, period }: { list: Source["unlinked"]; currency: Currency; period: Period }) {
  const some = (list ?? []).filter((x) => x.currency === currency && x.on >= period.start && x.on <= period.end);
  if (some.length === 0) return null;
  return (
    <p className="rounded-lg border border-line bg-surface p-4 text-sm text-fg" data-testid="commission-unlinked">
      {some.length === 1 ? "1 card payment" : `${some.length} card payments`} in these dates, {money(some.reduce((n, x) => n + x.cents, 0), currency)}, {some.length === 1 ? "was" : "were"} taken without a visit on the calendar, so no commission is counted. If it&apos;s owed, add it as an adjustment.
    </p>
  );
}

export function OwnerOnly() {
  return <section role="alert" className="rounded-lg border border-line bg-surface-sunken p-6 text-sm text-fg">Only the studio owner can see commissions.</section>;
}
