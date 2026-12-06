import type { ReactNode } from "react";
import { PendingLink } from "@/components/pending-link";
import { buttonClasses } from "@/components/ui/button";

export const VISIT_ACTION_CLASS = buttonClasses({ variant: "secondary", size: "sm" });
const CHART_ACTION_CLASS = buttonClasses({ variant: "primary", size: "sm" });
const QUIET_ACTION_CLASS = buttonClasses({ variant: "quiet", size: "sm" });

export function VisitActionRow({
  checkout,
  rebookHref,
  chartHref,
  clientHref,
  nextAction,
  consultation,
  intake,
}: {
  /** The owner's Checkout / Mark completed control (or its status badge). Null for a practitioner who cannot check out. */
  checkout: ReactNode;
  rebookHref: string;
  chartHref: string | null;
  clientHref?: string;
  /** The resolved next action, or null when it would only repeat the Chart button. */
  nextAction: { href: string; label: string } | null;
  consultation: { href: string; label: string };
  intake: { href: string; label: string } | null;
}) {
  return (
    <div data-testid="today-row-actions" className="order-1 ml-[5.75rem] flex min-w-0 basis-full flex-wrap items-start gap-x-1.5 gap-y-1">
      {checkout && <div data-testid="today-row-checkout" className="min-w-0 [&>div]:flex [&>div]:flex-wrap [&>div]:items-center [&>div]:gap-x-2 [&>div>p]:m-0">{checkout}</div>}
      <div role="group" aria-label="Visit links" className="flex min-w-0 flex-wrap items-start gap-1.5">
        {chartHref && (
          <PendingLink href={chartHref} data-testid="today-chart" prefetch={false} pendingLabel="Opening chart…" className={CHART_ACTION_CLASS}>
            Chart
          </PendingLink>
        )}
        <PendingLink href={rebookHref} data-testid="today-rebook" pendingLabel="Opening calendar…" className={VISIT_ACTION_CLASS}>
          Rebook
        </PendingLink>
        {nextAction && (
          <PendingLink href={nextAction.href} data-testid="today-next-action" pendingLabel="Opening…" className={VISIT_ACTION_CLASS}>
            {nextAction.label}
          </PendingLink>
        )}
        {/* One link per destination: skipped when the next action already opens the client ("Open client", "Review Before Today"). */}
        {clientHref && nextAction?.href !== clientHref && (
          <PendingLink href={clientHref} data-testid="today-open-client" pendingLabel="Opening client…" className={QUIET_ACTION_CLASS}>
            Open client
          </PendingLink>
        )}
        {/* Consultation notes in ONE TAP from the Dashboard. It NAVIGATES to the canonical practitioner writer
            (/clients/<id>?tab=treatment, client_clinical_notes) exactly as the appointment-side ConsultationNotesCard does.
            No modal, no drawer, no second textarea, no second note action, no second clinical-note loader. */}
        <PendingLink href={consultation.href} data-testid="today-consultation-notes" pendingLabel="Opening client…" className={QUIET_ACTION_CLASS}>
          {consultation.label}
        </PendingLink>
        {intake && (
          <PendingLink href={intake.href} data-testid="today-review-intake" pendingLabel="Opening intake…" className={QUIET_ACTION_CLASS}>
            {intake.label}
          </PendingLink>
        )}
      </div>
    </div>
  );
}

/**
 * The private reminder written for the very next session. It always has its OWN BLUE box, apart from the yellow
 * pinned notes. Whether it exists at all (and so when it expires) is decided upstream by immediateVisitPlans.
 */
export function NextSessionReminder({ note }: { note: string }) {
  return (
    <section
      data-testid="dashboard-prep-remember"
      aria-label="From last visit, for today"
      title={note}
      className="mb-2 min-w-0 whitespace-pre-wrap break-words rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-xs dark:border-blue-900 dark:bg-blue-950/40"
    >
      <h3 className="text-[10px] font-semibold uppercase tracking-wider text-blue-800 dark:text-blue-300">From last visit, for today</h3>{" "}
      <p className="mt-0.5 whitespace-pre-wrap break-words leading-5 text-blue-950 dark:text-blue-100">{note}</p>
    </section>
  );
}
