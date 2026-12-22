import { PendingGetForm, PendingSubmit } from "@/components/pending-get-form";
import { PendingLink } from "@/components/pending-link";
import { buttonClasses } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/feedback-state";
import { FieldLabel, fieldControlClass } from "@/components/ui/field";
import { PageHeader } from "@/components/ui/page-header";
import { Panel } from "@/components/ui/panel";
import { RANGE_REFUSED, reimbursementReceiptHref, resolveReimbursementRange } from "@/lib/finance/reimbursement-receipt";
import type { ReimbursementRead } from "@/lib/finance/reimbursement-receipt-read";
import { formatLocalDate, isLocalDate } from "@/lib/finance/statement-document";
import { STATEMENTS_BASE } from "@/lib/finance/statement-screen";

import { ReimbursementPaper } from "./reimbursement-paper";
import { PRINT_CSS } from "./statement-print-view";

type Refusal = Extract<ReimbursementRead, { ok: false }>["refusal"];

const REFUSAL_COPY: Record<Refusal, { title: string; description: string }> = {
  not_owner: { title: "Only the studio owner can prepare this receipt.", description: "Ask the studio owner." },
  not_found: { title: "That client was not found in this studio.", description: "Open the client from Statements." },
  bad_range: { title: "Check the dates.", description: RANGE_REFUSED },
  currency_unknown: { title: "The payment currency could not be read.", description: "Check that payments are set up, then try again." },
  too_many: { title: "This client has too many visits to list exactly.", description: "Nothing is shown, so no visit is missed without you knowing." },
  unavailable: { title: "The receipt could not be prepared.", description: "Some records could not be read, so nothing is shown. Try again." },
};

export function ReimbursementScreen({ clientId, today, from, to, result }: {
  clientId: string;
  today: string;
  from: string | string[] | undefined;
  to: string | string[] | undefined;
  result: ReimbursementRead;
}) {
  const asked = resolveReimbursementRange(from, to, today);
  const shown = {
    from: asked.ok ? asked.range.startLocal : isLocalDate(from) ? from : `${today.slice(0, 4)}-01-01`,
    to: asked.ok ? asked.range.endLocalInclusive : isLocalDate(to) ? to : today,
  };
  const lastYear = Number(today.slice(0, 4)) - 1;
  const quick = buttonClasses({ variant: "quiet" });
  const refusal = result.ok ? null : REFUSAL_COPY[result.refusal];
  return (
    <div className="space-y-6 text-fg">
      <style>{PRINT_CSS}</style>
      <div data-print-hide className="space-y-6">
        <PendingLink href={`${STATEMENTS_BASE}/${encodeURIComponent(clientId)}?view=history`} className="inline-flex min-h-[44px] items-center text-sm text-fg-muted underline underline-offset-4 hover:text-fg">
          Back to the client statement
        </PendingLink>
        <PageHeader title="Receipt for an insurer" description="List the treatment this client paid for. Print it or save it as a PDF, and the client can send it to their insurer." />
        <Panel title="Dates">
          <PendingGetForm action={reimbursementReceiptHref(clientId)} className="flex flex-wrap items-end gap-3" aria-label="Receipt dates">
            <FieldLabel label="From"><input type="date" name="from" required defaultValue={shown.from} max={today} className={fieldControlClass({ fullWidth: false })} /></FieldLabel>
            <FieldLabel label="To"><input type="date" name="to" required defaultValue={shown.to} max={today} className={fieldControlClass({ fullWidth: false })} /></FieldLabel>
            <PendingSubmit className={buttonClasses({ variant: "secondary" })}>Show visits</PendingSubmit>
            <PendingLink href={reimbursementReceiptHref(clientId)} className={quick}>This year</PendingLink>
            <PendingLink href={reimbursementReceiptHref(clientId, { startLocal: `${lastYear}-01-01`, endLocalInclusive: `${lastYear}-12-31` })} className={quick}>Last year</PendingLink>
          </PendingGetForm>
        </Panel>
      </div>
      {refusal ? <ErrorState title={refusal.title} description={refusal.description} retry={!result.ok && result.refusal === "unavailable" ? { href: reimbursementReceiptHref(clientId, asked.ok ? asked.range : undefined) } : undefined} /> : null}
      {result.ok && result.receipt.visits.length === 0 ? (
        <EmptyState headingLevel={2} title="No paid visits in these dates" description="A visit is listed once it is completed and its payment is confirmed." />
      ) : null}
      <ReimbursementPaper key={clientId} result={result} />
      {result.ok && result.receipt.leftOut.length > 0 ? (
        <div data-print-hide>
          <Panel title="Not on this receipt" aside={`${result.receipt.leftOut.length} in these dates`}>
            <ul className="divide-y divide-line text-sm">
              {result.receipt.leftOut.map((v) => (
                <li key={`${v.appointmentId}:${v.why}`} className="flex flex-wrap justify-between gap-x-4 py-2">
                  <span>{formatLocalDate(v.localDate)}</span>
                  <span className="text-fg-muted">{v.why}</span>
                </li>
              ))}
            </ul>
          </Panel>
        </div>
      ) : null}
    </div>
  );
}
