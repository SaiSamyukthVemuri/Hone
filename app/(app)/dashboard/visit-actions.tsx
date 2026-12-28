import type { ReactNode } from "react";
import { PendingLink } from "@/components/pending-link";
import { buttonClasses } from "@/components/ui/button";
import { cx } from "@/components/ui/control-base";
import { ChartLink } from "./today-row";

export const VISIT_ACTION_CLASS = buttonClasses({ variant: "secondary", size: "sm" });
export const VISIT_DUE_CLASS = buttonClasses({ variant: "secondary", size: "sm", className: "border-warning-fg! text-warning-fg!" });
const QUIET_ACTION_CLASS = buttonClasses({ variant: "quiet", size: "sm" });

export const VISIT_BODY_WIDTH = "grow basis-[clamp(18rem,calc((34rem-100%)*999),100%)]";
export const VISIT_TEXT_WIDTH = "min-w-0 grow basis-[clamp(0rem,calc((13rem-100%)*999),100%)] grid grid-cols-1 content-start gap-y-1 @min-[46rem]/visit:grid-cols-2 @min-[46rem]/visit:gap-x-3 [&>:nth-child(n+3)]:col-span-full";
export const UNDER_VISIT_TEXT = "pl-[clamp(0rem,calc((100%-13rem)*999),5.75rem)]";
const VISIT_ACTIONS_PLACE = "max-w-full pl-[clamp(0rem,min(calc((34rem-100%)*999),calc((100%-20rem)*999)),5.75rem)] sm:ml-auto page:not-has-[a,div]:-my-2";

export function VisitActionRow({ checkout, chartHref, finishVisit, more }: {
  checkout: ReactNode;
  chartHref: string | null;
  finishVisit: { href: string; label: string } | null;
  more: ReactNode;
}) {
  return (
    <div data-testid="today-row-actions" className={cx("flex min-w-0 flex-wrap items-start gap-1.5 max-sm:gap-x-1", VISIT_ACTIONS_PLACE)}>
      {chartHref && (
        <ChartLink href={chartHref} />
      )}
      {checkout}
      {finishVisit && (
        <PendingLink href={finishVisit.href} data-testid="today-next-action" pendingLabel="Opening…" className={VISIT_DUE_CLASS}>
          {finishVisit.label}
        </PendingLink>
      )}
      {more}
    </div>
  );
}

export function VisitLinks({ checkout, chartHref, rebookHref, clientHref, nextAction, consultation, intake, children }: {
  checkout: ReactNode;
  chartHref: string | null;
  rebookHref: string;
  clientHref?: string;
  nextAction: { href: string; label: string } | null;
  consultation: { href: string; label: string };
  intake: { href: string; label: string } | null;
  children?: ReactNode;
}) {
  return (
    <div role="group" aria-label="Visit links" className="flex min-w-0 flex-wrap items-start gap-1.5">
      {chartHref && (
        <PendingLink href={chartHref} data-testid="today-chart" prefetch={false} pendingLabel="Opening chart…" className={VISIT_ACTION_CLASS}>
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
      {clientHref && nextAction?.href !== clientHref && (
        <PendingLink href={clientHref} data-testid="today-open-client" pendingLabel="Opening client…" className={QUIET_ACTION_CLASS}>
          Open client
        </PendingLink>
      )}
      <PendingLink href={consultation.href} data-testid="today-consultation-notes" pendingLabel="Opening client…" className={QUIET_ACTION_CLASS}>
        {consultation.label}
      </PendingLink>
      {intake && (
        <PendingLink href={intake.href} data-testid="today-review-intake" pendingLabel="Opening intake…" className={QUIET_ACTION_CLASS}>
          {intake.label}
        </PendingLink>
      )}
      {children}
      {checkout}
    </div>
  );
}

export function NextSessionReminder({ note }: { note: string }) {
  return (
    <section
      data-testid="dashboard-prep-remember"
      aria-label="From last visit, for this visit"
      title={note}
      className="min-w-0 break-words rounded-md bg-blue-50 px-3 py-2 text-xs dark:bg-blue-950/40"
    >
      <h3 className="text-xs font-semibold text-blue-800 dark:text-blue-300">From last visit, for this visit</h3>{" "}
      <p className="mt-0.5 whitespace-pre-wrap break-words leading-5 text-blue-950 dark:text-blue-100">{note}</p>
    </section>
  );
}
