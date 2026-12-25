import Link from "next/link";

import { PendingContainerLink } from "@/components/pending-link";
import { INTERACTIVE_ROW, cx } from "@/components/ui/control-base";
import { DataDot } from "@/components/ui/data-dot";
import { SEGMENT_TRACK, segmentClass } from "@/components/ui/segmented-control";
import { formatLocalDateLabel } from "@/lib/booking/tz";
import type { FinancialBriefing } from "@/lib/finance/financial-briefing";
import {
  PAST_STILL_CONFIRMED_IS_A_RECORD_STATE,
  PERMANENT_LINES,
  UNKNOWN_EXPLANATION,
  UNKNOWN_LABEL,
} from "@/lib/finance/financial-copy";
import type { Fact, FinancialUnknownCause } from "@/lib/finance/financial-fact";
import type { ReportingPeriod } from "@/lib/booking/reporting-period";

const PERIODS: ReadonlyArray<{ key: ReportingPeriod; label: string }> = [
  { key: "today", label: "Day" },
  { key: "week", label: "Week" },
  { key: "month", label: "Month" },
];

const MARK: Record<FinancialUnknownCause, React.ReactNode> = {
  not_recorded: (
    <circle cx="7" cy="7" r="5" fill="none" strokeWidth="1.6" strokeDasharray="2 2" />
  ),
  unavailable: (
    <>
      <circle cx="7" cy="7" r="5" fill="none" strokeWidth="1.6" />
      <path d="M4.5 7h5" strokeWidth="1.6" strokeLinecap="round" />
    </>
  ),
  unknowable: (
    <>
      <circle cx="7" cy="7" r="5" fill="none" strokeWidth="1.6" />
      <path d="M3.8 10.2 10.2 3.8" strokeWidth="1.6" strokeLinecap="round" />
    </>
  ),
  not_yet_supported: (
    <rect x="2.2" y="2.2" width="9.6" height="9.6" rx="1.6" fill="none" strokeWidth="1.6" />
  ),
  not_enumerable: (
    <>
      <path d="M2.5 4.5h9" strokeWidth="1.6" strokeLinecap="round" />
      <path d="M2.5 7.5h9" strokeWidth="1.6" strokeLinecap="round" />
      <path d="M2.5 10.5h6" strokeWidth="1.6" strokeLinecap="round" />
    </>
  ),
};

const ACTIONABLE: ReadonlySet<FinancialUnknownCause> = new Set<FinancialUnknownCause>([
  "not_recorded",
  "not_enumerable",
]);

function Mark({ cause }: { cause: FinancialUnknownCause }) {
  return (
    <svg
      viewBox="0 0 14 14"
      width="14"
      height="14"
      aria-hidden="true"
      stroke="currentColor"
      className="mt-[3px] shrink-0"
    >
      {MARK[cause]}
    </svg>
  );
}

function Unknown({ cause }: { cause: FinancialUnknownCause }) {
  const actionable = ACTIONABLE.has(cause);
  return (
    <div
      className={`flex gap-2 rounded-lg p-3 ${
        actionable
          ? "bg-warning-surface text-warning-fg"
          : "bg-surface-sunken text-fg"
      }`}
    >
      <Mark cause={cause} />
      <div className="min-w-0">
        <p className="text-sm font-medium">{UNKNOWN_LABEL[cause]}</p>
        <p className="mt-1 text-xs leading-relaxed">{UNKNOWN_EXPLANATION[cause]}</p>
      </div>
    </div>
  );
}

function Visits({ fact }: { fact: Fact<number> }) {
  if (!fact.known) return <Unknown cause={fact.cause} />;
  return (
    <p className="tabular-nums text-sm font-medium">
      {fact.value.toLocaleString()}
      <span className="ml-1 font-normal text-fg-muted">
        {fact.value === 1 ? "visit" : "visits"}
      </span>
    </p>
  );
}

function Row({ label, fact }: { label: string; fact: Fact<number> }) {
  return (
    <div className="flex flex-col gap-1 border-t border-line py-3 first:border-t-0 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
      <span className="text-sm">{label}</span>
      <div className="sm:text-right">
        <Visits fact={fact} />
      </div>
    </div>
  );
}

const PANEL = "flex min-w-0 flex-col gap-3 rounded-xl border border-line bg-surface p-4";

function FigureLink({ href, label, detail }: { href: string; label: string; detail: string }) {
  return (
    <PendingContainerLink
      href={href}
      pendingLabel="Opening Analytics…"
      className={cx("-mx-2 -mb-2 flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-0.5 rounded-lg px-2 py-2 text-sm", INTERACTIVE_ROW)}
    >
      <span className="min-w-0">
        <span className="block font-medium">{label}</span>
        <span className="block text-xs text-fg-muted">{detail}</span>
      </span>
      <span className="text-fg-muted">Analytics &rarr;</span>
    </PendingContainerLink>
  );
}

function datesLabel(from: string, to: string): string {
  return from === to ? formatLocalDateLabel(from) : `${formatLocalDateLabel(from)} to ${formatLocalDateLabel(to)}`;
}

export function FinancialSpine({ briefing, showOutstanding = false, week, ahead, children }: { briefing: FinancialBriefing; showOutstanding?: boolean; week?: string; ahead?: React.ReactNode; children?: React.ReactNode }) {
  const { calendar, startLocal, todayLocal } = briefing;
  const throughLocal = briefing.endLocalInclusive < todayLocal ? briefing.endLocalInclusive : todayLocal;
  const analytics = `/financials/analytics?period=custom&from=${startLocal}&to=${throughLocal}`;
  const dates = datesLabel(startLocal, throughLocal);
  return (
    <div className="flex w-full max-w-[920px] flex-col gap-4">
      <h1 className="text-2xl font-semibold tracking-tight">Financials</h1>

      {ahead}

      <header className={cx("flex flex-col gap-4", ahead ? "mt-4 border-t border-line-strong pt-8" : null)}>
        <nav className={`${SEGMENT_TRACK} self-start`} aria-label="Reporting period">
          {PERIODS.map((p) => {
            const active = p.key === briefing.period;
            return (
              <Link
                key={p.key}
                href={`/financials?period=${p.key}${week && week !== "next" ? `&ahead=${week}` : ""}`}
                aria-current={active ? "page" : undefined}
                className={segmentClass(active)}
              >
                {p.label}
              </Link>
            );
          })}
        </nav>

        <p className="text-sm text-fg">
          {datesLabel(startLocal, briefing.endLocalInclusive)}
          <span className="text-fg-muted"> · studio time, {briefing.timezone}</span>
        </p>
      </header>

      <section className={PANEL}>
        <h2 className="text-sm font-semibold">The calendar</h2>
        <div className="flex flex-col">
          <Row label="Appointments in this period" fact={calendar.booked} />
          <Row label="Still to happen" fact={calendar.stillToHappen} />
          <Row label="Past, still confirmed" fact={calendar.pastConfirmed} />
          <Row label="Cancelled" fact={calendar.cancelled} />
          <Row label="No-show" fact={calendar.noShow} />
        </div>
        <PartitionNote briefing={briefing} />
        {calendar.pastConfirmed.known && calendar.pastConfirmed.value > 0 ? (
          <p className="max-w-[68ch] text-xs leading-relaxed text-fg">
            {PAST_STILL_CONFIRMED_IS_A_RECORD_STATE}
          </p>
        ) : null}
      </section>

      <section className={PANEL}>
        <h2 className="flex items-center gap-2 text-sm font-semibold"><DataDot tone="positive" />Work actually completed</h2>
        {calendar.completed.known ? (
          <p className="text-2xl font-semibold tabular-nums tracking-tight">
            {calendar.completed.value.toLocaleString()}
            <span className="ml-2 text-sm font-normal text-fg-muted">
              {calendar.completed.value === 1 ? "visit" : "visits"}
            </span>
          </p>
        ) : (
          <Unknown cause={calendar.completed.cause} />
        )}
      </section>

      {children}

      <section className={PANEL}>
        <h2 className="text-sm font-semibold">Where the completed work went</h2>
        <FigureLink href={`${analytics}#ov-value`} label="From service value to collected" detail={dates} />
      </section>

      {showOutstanding ? (
        <section className={PANEL}>
          <h2 className="text-sm font-semibold">Outstanding balances</h2>
          <Link href="/financials/outstanding" className="inline-flex min-h-[44px] items-center text-sm underline underline-offset-2">
            See every client who owes for a finished visit
          </Link>
        </section>
      ) : null}

      <section className={PANEL}>
        <h2 className="text-sm font-semibold">Money in this period</h2>
        <FigureLink href={analytics} label="Collected, by visit date" detail={dates} />
      </section>

      <footer className="flex flex-col gap-2 border-t border-line pt-5">
        {PERMANENT_LINES.map((line) => (
          <p key={line} className="max-w-[68ch] text-xs leading-relaxed text-fg">
            {line}
          </p>
        ))}
      </footer>
    </div>
  );
}

function PartitionNote({ briefing }: { briefing: FinancialBriefing }) {
  const { partition, booked } = briefing.calendar;
  if (!booked.known) return null;
  if (partition.closed) {
    return (
      <p className="text-xs text-fg">
        Still to happen, past but still confirmed, completed, cancelled and no-show
        account for every appointment in this period. Completed is counted in the
        next section.
      </p>
    );
  }
  const statuses = partition.unrecognisedStatuses.length;
  const undatable = partition.undatableConfirmed;
  const reasons: string[] = [];
  if (statuses > 0) {
    reasons.push(
      `${statuses} appointment status${statuses === 1 ? "" : "es"} in this period ${
        statuses === 1 ? "is one" : "are ones"
      } this version of Hone does not recognise`,
    );
  }
  if (undatable > 0) {
    reasons.push(
      `${undatable} confirmed appointment${undatable === 1 ? "" : "s"} did not supply a start time Hone could read, so ${
        undatable === 1 ? "it is" : "they are"
      } counted as neither still to happen nor past`,
    );
  }
  return (
    <p className="text-xs text-warning-fg">
      {reasons.join("; and ")}, so still to happen, past but still confirmed,
      completed, cancelled and no-show do not account for every appointment in this
      period.
    </p>
  );
}
