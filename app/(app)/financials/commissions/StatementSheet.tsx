import { PrintButton } from "@/app/(app)/financials/statements/print-button";
import { PRINT_CSS } from "@/app/(app)/financials/statements/statement-print-view";
import { formatLocalDateLabel, localDateString } from "@/lib/booking/tz";
import type { Entry, Statement } from "@/lib/commissions/book";
import { periodLabel } from "@/lib/commissions/periods";
import { entrySteps, entryTitle, money, PAID_BY_LABEL } from "@/lib/commissions/words";
import { TD, TD_NUM, TH, TH_NUM } from "./parts";

// Security: no client names here, because the owner hands this to the practitioner.
export function StatementSheet({ s, entries, studioName, timezone, person, serviceOf, own = false, csvHref }: {
  s: Statement; entries: readonly Entry[]; studioName: string; timezone: string; person: string; serviceOf: ReadonlyMap<string, string | null>; own?: boolean; csvHref?: string;
}) {
  const c = s.currency;
  return (
    <article className="flex flex-col gap-5 text-fg" data-testid="statement-sheet">
      <style>{PRINT_CSS}</style>
      <header data-statement-header className="flex flex-col gap-1 border-b border-line pb-4">
        <p className="text-sm text-fg-muted">{studioName}</p>
        <h1 className="text-3xl font-semibold tracking-tight">Commission statement</h1>
        <p className="text-lg">{person}, {periodLabel({ start: s.period_start, end: s.period_end })}</p>
        <p className="text-sm text-fg-muted">{formatLocalDateLabel(s.period_start)} to {formatLocalDateLabel(s.period_end)}. Finalized {formatLocalDateLabel(localDateString(new Date(s.finalized_at), timezone))}. Amounts in {c.toUpperCase()}.</p>
      </header>
      <dl className="flex max-w-md flex-col gap-1 text-sm">
        {[["Earned", s.earned_cents], ["Adjustments, refunds and corrections", s.adjustment_cents], ...(s.brought_forward_cents ? [["Left over from earlier statements", s.brought_forward_cents]] : [])].map(([label, cents]) => (
          <div key={label} className="flex justify-between gap-4"><dt className="text-fg-muted">{label}</dt><dd className="tabular-nums">{money(cents as number, c)}</dd></div>
        ))}
        <div className="flex justify-between gap-4 border-t border-line pt-2 text-lg font-semibold"><dt>Total</dt><dd className="tabular-nums" data-testid="statement-total">{money(s.due_cents, c)}</dd></div>
        {s.payment && <div className="flex justify-between gap-4 text-fg-muted"><dt>Paid {formatLocalDateLabel(s.payment.paid_on)}, {PAID_BY_LABEL[s.payment.method].toLowerCase()}</dt><dd className="tabular-nums">{money(s.payment.amount_cents, c)}</dd></div>}
      </dl>
      <div className="flex flex-wrap items-center gap-3" data-print-hide>
        <PrintButton />
        {csvHref && <a href={csvHref} className="inline-flex min-h-[44px] items-center text-sm font-medium underline">Download CSV</a>}
      </div>
      {entries.length === 0 ? <p className="text-sm text-fg-muted">No lines. Only the amount left over from earlier statements.</p> : (
        <div className="overflow-x-auto rounded-lg border border-line bg-surface print:overflow-visible print:border-0">
          <table className="w-full text-sm">
            <caption className="sr-only">Lines in this statement</caption>
            <thead><tr className="border-b border-line"><th scope="col" className={TH}>Date</th><th scope="col" className={TH}>What</th><th scope="col" className={TH_NUM}>Commission</th></tr></thead>
            <tbody className="divide-y divide-line">
              {entries.map((e) => {
                const service = e.visit ? e.detail.service ?? serviceOf.get(e.visit) : null;
                return (
                  <tr key={e.key} className="align-top">
                    <td className={`${TD} whitespace-nowrap`}>{formatLocalDateLabel(e.on)}</td>
                    <td className={TD}><span className="break-words">{entryTitle(e)}{service ? `, ${service}` : ""}</span><span className="block text-fg-muted">{entrySteps(e, own).join(". ")}</span></td>
                    <td className={`${TD_NUM} font-medium`}>{money(e.amount, c)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-xs text-fg-muted">Hone worked out these amounts from the visits and payments recorded by the studio. This isn&apos;t a pay stub or a tax document.</p>
    </article>
  );
}
