import Link from "next/link";
import { formatStudioDateTime } from "@/lib/clients/last-visit";
import {
  FromLastVisitForToday,
  hasFromLastVisitContent,
} from "@/components/last-session-summary";
import { ClinicalUnavailableNotice } from "@/components/clinical-unavailable-notice";
import type { AreaSummary, LastSessionSummary } from "@/lib/sessions/clinical-summary";
import { StatusPill } from "@/components/ui/status-pill";
import { TEXT_LINK_FEEDBACK, cx } from "@/components/ui/control-base";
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
  timeZone: string;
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
  timeZone,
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
            <time dateTime={startedAt}>{formatStudioDateTime(startedAt, timeZone)}</time>
            {totalMinutes != null && totalMinutes > 0 && <span>· {totalMinutes} min</span>}
            {performerName && <span>· {performerName}</span>}
            {probeLot && <span data-testid="last-visit-probe-lot">· Lot {probeLot}</span>}
          </div>
          {!isLatestSession && (
            <p className="text-xs text-fg-muted">
              Most recent charted treatment. A newer session has no
              treatment details yet.
            </p>
          )}

          {summary && summary.areas.length > 0 ? (
            <div className="flex flex-col gap-3">
              {summary.areas.map((area) => (
                <AreaTreatmentFields key={area.name} area={area} modality={modality} />
              ))}
            </div>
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
              <StatusPill tone="success">Aftercare explained</StatusPill>
            ) : (
              <span className="text-xs text-fg-muted">Aftercare not marked</span>
            )}
            <Link
              href={`/clients/${clientId}/sessions/${sessionId}`}
              className={cx("inline-flex min-h-[44px] min-w-[44px] items-center text-[13px] font-medium text-fg", TEXT_LINK_FEEDBACK)}
            >
              Open treatment record <span aria-hidden className="ml-1">↗</span>
            </Link>
          </div>
        </div>
      ) : (
        <p className="text-sm text-fg-muted">No recorded visits yet.</p>
      )}
    </section>
  );
}

function AreaTreatmentFields({ area, modality }: { area: AreaSummary; modality: string | null }) {
  const machine = area.machineSetup ? area.settingsLine : null;
  const fields: Array<[string, string | null]> = [
    ["Frequency", area.frequency],
    ...(machine
      ? []
      : ([
          ["Mode", area.mode],
          ["Technique", area.technique],
          ["Intensity", area.intensity],
        ] as Array<[string, string | null]>)),
    ["Probe", area.probeLine],
    ["Tolerance", area.toleranceLine],
    ["Skin response", area.reactionLine],
  ];
  const shown = fields.filter((f): f is [string, string] => f[1] !== null);
  return (
    <div data-testid="last-visit-area">
      <p className="flex flex-wrap items-center gap-2 text-[15px] font-semibold text-fg">
        {area.name}
        {modality && (
          <span className="rounded-full bg-surface-sunken px-2 py-0.5 text-[11px] font-medium capitalize text-fg">{modality}</span>
        )}
      </p>
      {machine && (
        <div data-testid="last-visit-machine-settings" className="mt-2 min-w-0">
          <p className="text-[11px] font-medium uppercase tracking-wide text-fg-muted">Machine settings</p>
          <p className="mt-0.5 break-words text-[13px] text-fg">{machine}</p>
        </div>
      )}
      {shown.length > 0 ? (
        <dl data-testid="last-visit-fields" className="mt-2 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
          {shown.map(([label, value]) => (
            <div key={label} className="min-w-0">
              <dt className="text-[11px] font-medium uppercase tracking-wide text-fg-muted">{label}</dt>
              <dd className="mt-0.5 break-words text-[13px] text-fg">{value}</dd>
            </div>
          ))}
        </dl>
      ) : machine ? null : (
        <p className="mt-1 text-sm text-fg-muted">Open the treatment record for full details.</p>
      )}
    </div>
  );
}
