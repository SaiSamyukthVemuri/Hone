import Link from "next/link";
import { FormattedDateTime } from "@/components/formatted-date-time";
import {
  AreaSummaries,
  FromLastVisitForToday,
  hasFromLastVisitContent,
} from "@/components/last-session-summary";
import { ClinicalUnavailableNotice } from "@/components/clinical-unavailable-notice";
import type { LastSessionSummary } from "@/lib/sessions/clinical-summary";

type LastVisitCardProps = {
  clientId: string;
  sessionId: string | null;
  startedAt: string | null;
  modality: string | null;
  performerName: string | null;
  aftercareExplainedAt: string | null;
  totalMinutes: number | null;
  isLatestSession: boolean;
  summary: LastSessionSummary | null;
  unavailable: boolean;
};

export function LastVisitCard({
  clientId,
  sessionId,
  startedAt,
  modality,
  performerName,
  aftercareExplainedAt,
  totalMinutes,
  isLatestSession,
  summary,
  unavailable,
}: LastVisitCardProps) {
  return (
    <section data-testid="profile-last-charted-treatment-detail" className="flex flex-col gap-2">
      <div>
        <h2 className="text-sm font-semibold uppercase tracking-wider text-neutral-600 dark:text-neutral-300">
          Last charted treatment
        </h2>
        <p className="text-xs text-neutral-400 dark:text-neutral-500">
          What we did last time
        </p>
      </div>
      {unavailable ? (
        <ClinicalUnavailableNotice testId="last-visit-unavailable" />
      ) : sessionId && startedAt ? (
        <div className="rounded-lg border border-neutral-200 dark:border-neutral-800">
          <div className="p-5">
            <div className="flex flex-wrap items-baseline justify-between gap-3">
              <div>
                <div className="text-sm font-medium">
                  <FormattedDateTime iso={startedAt} />
                </div>
                <div className="text-xs text-neutral-500">
                  {modality}
                  {performerName && ` · ${performerName}`}
                  {totalMinutes != null &&
                    totalMinutes > 0 &&
                    ` · ${totalMinutes} min`}
                </div>
                {!isLatestSession && (
                  <p className="mt-1 text-xs text-neutral-500">
                    Most recent charted treatment. A newer session has no
                    treatment details yet.
                  </p>
                )}
              </div>
              <Link
                href={`/clients/${clientId}/sessions/${sessionId}`}
                className="inline-flex items-center min-h-[44px] min-w-[44px] text-xs font-medium text-neutral-700 hover:underline dark:text-neutral-300"
              >
                Open session
              </Link>
            </div>

            <div className="mt-3">
              {aftercareExplainedAt ? (
                <span className="inline-flex items-center rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">
                  Aftercare explained
                </span>
              ) : (
                <span className="inline-flex items-center rounded-full bg-neutral-100 px-2.5 py-0.5 text-xs font-medium text-neutral-500 dark:bg-neutral-800 dark:text-neutral-400">
                  Aftercare not marked
                </span>
              )}
            </div>

            {summary && summary.areas.length > 0 ? (
              <div className="mt-3">
                <AreaSummaries summary={summary} />
              </div>
            ) : (
              <p className="mt-3 text-sm text-neutral-500">
                Open the session for full treatment details.
              </p>
            )}
          </div>

          {summary && hasFromLastVisitContent(summary) && (
            <FromLastVisitForToday summary={summary} attached />
          )}
        </div>
      ) : (
        <div className="rounded-lg border border-dashed border-neutral-300 bg-neutral-50 px-5 py-8 text-sm text-neutral-500 dark:border-neutral-700 dark:bg-neutral-900">
          No recorded visits yet.
        </div>
      )}
    </section>
  );
}
