import Link from "next/link";
import { FormattedDateTime } from "@/components/formatted-date-time";
import {
  AreaSummaries,
  FromLastVisitForToday,
  hasFromLastVisitContent,
} from "@/components/last-session-summary";
import { ClinicalUnavailableNotice } from "@/components/clinical-unavailable-notice";
import type { LastSessionSummary } from "@/lib/sessions/clinical-summary";
import { PROFILE_PANEL, PROFILE_TEXT_ACTION, ProfilePanelHeading } from "@/components/profile-panel";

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
  showForToday?: boolean;
  probeLot?: string | null;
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
  showForToday = true,
  probeLot = null,
}: LastVisitCardProps) {
  return (
    <section data-testid="profile-last-charted-treatment-detail" className={`${PROFILE_PANEL} flex flex-col`}>
      <ProfilePanelHeading
        title="Last charted treatment"
        description="What we did last time"
        action={
          <Link href={`/clients/${clientId}?tab=sessions`} className={PROFILE_TEXT_ACTION}>
            All sessions <span aria-hidden>›</span>
          </Link>
        }
      />
      {unavailable ? (
        <ClinicalUnavailableNotice testId="last-visit-unavailable" />
      ) : sessionId && startedAt ? (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-fg-muted">
            <FormattedDateTime iso={startedAt} />
            {totalMinutes != null && totalMinutes > 0 && <span>· {totalMinutes} min</span>}
            {performerName && <span>· {performerName}</span>}
            {probeLot && <span data-testid="last-visit-probe-lot">· Lot {probeLot}</span>}
            {modality && (
              <span className="rounded-full bg-surface-sunken px-2 py-0.5 text-[11px] capitalize text-fg">{modality}</span>
            )}
          </div>
          {!isLatestSession && (
            <p className="text-xs text-fg-muted">
              Most recent charted treatment. A newer session has no
              treatment details yet.
            </p>
          )}

          {summary && summary.areas.length > 0 ? (
            <AreaSummaries summary={summary} />
          ) : (
            <p className="text-sm text-fg-muted">
              Open the session for full treatment details.
            </p>
          )}

          {showForToday && summary && hasFromLastVisitContent(summary) && (
            <FromLastVisitForToday summary={summary} attached />
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
            {aftercareExplainedAt ? (
              <span className="inline-flex items-center rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">
                Aftercare explained
              </span>
            ) : (
              <span className="text-xs text-fg-muted">Aftercare not marked</span>
            )}
            <Link
              href={`/clients/${clientId}/sessions/${sessionId}`}
              className="inline-flex min-h-[44px] min-w-[44px] items-center text-[13px] font-medium text-fg hover:underline"
            >
              Open session <span aria-hidden className="ml-1">↗</span>
            </Link>
          </div>
        </div>
      ) : (
        <p className="text-sm text-fg-muted">No recorded visits yet.</p>
      )}
    </section>
  );
}
