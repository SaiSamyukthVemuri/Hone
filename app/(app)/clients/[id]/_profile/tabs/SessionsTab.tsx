import type { ComponentProps } from "react";
import { ClientAppointmentTimeline } from "@/components/client-appointment-timeline";
import { ClinicalUnavailableNotice } from "@/components/clinical-unavailable-notice";
import { formatStudioDateTime } from "@/lib/clients/last-visit";
import {
  AreaSummaries,
  FromLastVisitForToday,
  hasFromLastVisitContent,
} from "@/components/last-session-summary";
import { PendingLink } from "@/components/pending-link";
import { PROFILE_PANEL, PROFILE_TEXT_ACTION, ProfilePanel } from "@/components/profile-panel";
import { ElectrolysisEntryRow, LaserEntryRow } from "@/components/entry-row";
import { SessionTimeline } from "@/components/session-timeline";
import { TreatmentTimeCard } from "@/components/treatment-time-card";
import { TEXT_LINK_FEEDBACK, cx } from "@/components/ui/control-base";
import type { LastSessionSummary } from "@/lib/sessions/clinical-summary";
import type { ElectrolysisEntry, LaserEntry, Session } from "@/lib/types/database";

type LastTreatment = Pick<Session, "id" | "started_at" | "modality" | "price_paid_cents"> & {
  electrolysis_entries: ElectrolysisEntry[];
  laser_entries: LaserEntry[];
};

export type SessionsTabProps = {
  clientId: string;
  timeZone: string;
  email: string | null;
  isOwner: boolean;
  formatPrice: (cents: number) => string;
  treatmentTime: ComponentProps<typeof TreatmentTimeCard>;
  clinicalHistoryUnavailable: boolean;
  lastTreatment: LastTreatment | null;
  lastTreatmentPerformer: string | null;
  lastTreatmentSummary: LastSessionSummary | null;
  newestSessionId: string | null;
  preClientWatchPlan: LastSessionSummary | null;
  appointmentTimeline: ComponentProps<typeof ClientAppointmentTimeline>["rows"];
  walkIns: ComponentProps<typeof SessionTimeline>["sessions"];
  attributionRoster: ComponentProps<typeof SessionTimeline>["practitioners"];
};

export function SessionsTab({
  clientId,
  timeZone,
  email,
  isOwner,
  formatPrice,
  treatmentTime,
  clinicalHistoryUnavailable,
  lastTreatment,
  lastTreatmentPerformer,
  lastTreatmentSummary,
  newestSessionId,
  preClientWatchPlan,
  appointmentTimeline,
  walkIns,
  attributionRoster,
}: SessionsTabProps) {
  return (
    <div
      data-testid="profile-sessions-tab"
      className="mx-auto flex w-full max-w-[980px] flex-col gap-3 min-[761px]:grid min-[761px]:grid-cols-[218px_minmax(0,1fr)] min-[761px]:items-start min-[761px]:gap-5"
    >
      <aside aria-label="Contact" className="min-w-0">
        <ProfilePanel side title="Contact" testId="sessions-contact">
          <p className="text-xs text-fg-muted [overflow-wrap:anywhere]">{email && email.length > 0 ? email : "Not recorded"}</p>
          <PendingLink
            href={`/clients/${clientId}/edit`}
            pendingLabel="Opening the client editor…"
            className={`${PROFILE_TEXT_ACTION} mt-1 w-fit justify-start text-fg underline`}
          >
            Edit contact
          </PendingLink>
        </ProfilePanel>
      </aside>

      <div className="flex min-w-0 flex-col gap-5">
        <TreatmentTimeCard {...treatmentTime} />

        <section data-testid="sessions-last-treatment" className={cx(PROFILE_PANEL, "flex flex-col")}>
          <div className="mb-4 min-w-0">
            <h2 className="text-lg font-semibold tracking-tight text-fg">Last charted treatment</h2>
            <p className="mt-0.5 text-xs leading-snug text-fg-muted">What we did last time</p>
          </div>
          {clinicalHistoryUnavailable ? (
            <ClinicalUnavailableNotice testId="sessions-last-treatment-unavailable" />
          ) : lastTreatment ||
            (preClientWatchPlan &&
              hasFromLastVisitContent(preClientWatchPlan)) ? (
            <div className="flex flex-col">
              {lastTreatment ? (
                <>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-fg-muted">
                    <span>{formatStudioDateTime(lastTreatment.started_at, timeZone)}</span>
                    {lastTreatmentPerformer && <span>· {lastTreatmentPerformer}</span>}
                    <span className="rounded-full bg-surface-sunken px-2 py-0.5 text-[11px] capitalize text-fg">{lastTreatment.modality}</span>
                    {isOwner && lastTreatment.price_paid_cents != null &&
                      ` · Session price ${formatPrice(lastTreatment.price_paid_cents)}`}
                  </div>
                  {lastTreatment.id !== newestSessionId && (
                    <p className="mt-1 text-xs text-fg-muted">
                      Most recent charted treatment. A newer session has no
                      treatment details yet.
                    </p>
                  )}
                  {lastTreatmentSummary &&
                  lastTreatmentSummary.areas.length > 0 ? (
                    <div className="mt-3">
                      <AreaSummaries summary={lastTreatmentSummary} />
                    </div>
                  ) : (
                    <LastSessionEntries
                      modality={lastTreatment.modality}
                      electrolysisEntries={lastTreatment.electrolysis_entries}
                      laserEntries={lastTreatment.laser_entries}
                    />
                  )}
                  <div className="mt-3 flex flex-wrap items-center justify-end gap-2 border-t border-line pt-3">
                    <PendingLink
                      href={`/clients/${clientId}/sessions/${lastTreatment.id}`}
                      pendingLabel="Opening session…"
                      className={cx("inline-flex items-center min-h-[44px] min-w-[44px] text-[13px] font-medium text-fg", TEXT_LINK_FEEDBACK)}
                    >
                      Open session <span aria-hidden className="ml-1">↗</span>
                    </PendingLink>
                  </div>
                </>
              ) : (
                <p className="text-sm text-fg-muted">No charted treatments yet.</p>
              )}
              {preClientWatchPlan &&
                hasFromLastVisitContent(preClientWatchPlan) && (
                  <div className="-mx-4 -mb-4 mt-4 md:-mx-5 md:-mb-[18px]">
                    <FromLastVisitForToday
                      summary={preClientWatchPlan}
                      attached
                    />
                  </div>
                )}
            </div>
          ) : (
            <p className="text-sm text-fg-muted">No charted treatments yet.</p>
          )}
        </section>

        <ClientAppointmentTimeline clientId={clientId} rows={appointmentTimeline} />

        {walkIns.length > 0 && (
          <details data-testid="sessions-without-appointment" className="group/walkins py-[9px]">
            <summary className="flex min-h-[44px] cursor-pointer list-none items-center [&::-webkit-details-marker]:hidden">
              <h2 className="text-[13px] font-semibold text-fg">
                <span aria-hidden className="mr-1 inline-block text-fg-muted transition-transform group-open/walkins:rotate-90">▸</span>
                Sessions without an appointment ({walkIns.length})
              </h2>
            </summary>
            <div className="mt-3">
              <SessionTimeline
                clientId={clientId}
                sessions={walkIns}
                practitioners={attributionRoster}
                timeZone={timeZone}
              />
            </div>
          </details>
        )}
      </div>
    </div>
  );
}

function LastSessionEntries({
  modality,
  electrolysisEntries,
  laserEntries,
}: {
  modality: "electrolysis" | "laser";
  electrolysisEntries: ElectrolysisEntry[];
  laserEntries: LaserEntry[];
}) {
  if (modality === "electrolysis") {
    if (electrolysisEntries.length === 0) {
      return null;
    }
    const sorted = [...electrolysisEntries].sort(
      (a, b) =>
        new Date(a.created_at).getTime() - new Date(b.created_at).getTime(),
    );
    return (
      <ul className="mt-4 flex flex-col gap-2">
        {sorted.map((e) => (
          <li key={e.id}>
            <ElectrolysisEntryRow entry={e} />
          </li>
        ))}
      </ul>
    );
  }
  if (laserEntries.length === 0) {
    return null;
  }
  const sorted = [...laserEntries].sort(
    (a, b) =>
      new Date(a.created_at).getTime() - new Date(b.created_at).getTime(),
  );
  return (
    <ul className="mt-4 flex flex-col gap-2">
      {sorted.map((e) => (
        <li key={e.id}>
          <LaserEntryRow entry={e} />
        </li>
      ))}
    </ul>
  );
}
