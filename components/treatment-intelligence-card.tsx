import { displayArea } from "@/lib/sessions/display-area";
import { PROFILE_PANEL, ProfilePanelHeading } from "@/components/profile-panel";
import { machineSetupLine } from "@/lib/sessions/machine-setup-line";
import { DISCLOSURE_ROW_FEEDBACK, cx } from "@/components/ui/control-base";
import { ClinicalUnavailableNotice } from "@/components/clinical-unavailable-notice";
import { formatStudioDate } from "@/lib/clients/last-visit";
import type {
  AreaIntelligence,
  TreatmentIntelligence,
} from "@/lib/sessions/treatment-intelligence";

function NotRecorded() {
  return <span className="not-recorded font-normal text-fg-muted">Not recorded</span>;
}

function Stat({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col">
      <span className="text-lg font-semibold leading-tight tracking-tight text-fg tabular-nums [&:has(>span.not-recorded)]:text-sm">{children}</span>
      <span className="mt-0.5 text-xs text-fg-muted">{label}</span>
    </div>
  );
}

function num(n: number): string {
  return n.toLocaleString("en-CA");
}

function AreaCard({ area, timeZone }: { area: AreaIntelligence; timeZone: string }) {
  const stats = [
    `${area.sessions} ${area.sessions === 1 ? "session" : "sessions"}`,
    area.minutes != null ? `${num(area.minutes)} min` : null,
    area.hairs != null ? `${num(area.hairs)} hairs` : null,
    area.hairsPerMinute != null ? `${area.hairsPerMinute} hairs/min` : null,
  ]
    .filter(Boolean);
  const setup = [
    area.latestFrequency,
    area.latestProbe,
    ...(area.latestMachineSetup
      ? [machineSetupLine(area.latestMachineSetup)]
      : [area.latestModeLabel, area.latestEnergyLevel != null ? `EL ${area.latestEnergyLevel}` : null]),
  ]
    .filter(Boolean);
  return (
    <li className="text-sm">
      <details className="group" data-testid="intelligence-area">
        <summary className={cx("-mx-2 flex min-h-[44px] cursor-pointer list-none items-center justify-between gap-3 rounded-lg px-2 py-2.5 [&::-webkit-details-marker]:hidden", DISCLOSURE_ROW_FEEDBACK)}>
          <span className="min-w-0">
            <span className="block font-medium">{displayArea(area.name)}</span>
            <span className="flex flex-wrap gap-x-3 text-xs text-fg-muted">{stats.map((stat, i) => <span key={i}>{stat}</span>)}</span>
          </span>
          <span className="inline-flex shrink-0 items-center gap-1.5 text-xs text-fg-muted">
            <time dateTime={area.lastTreated}>{formatStudioDate(area.lastTreated, timeZone)}</time>
            <svg aria-hidden="true" viewBox="0 0 24 24" className="size-3.5 fill-none stroke-current stroke-2 transition-transform group-open:rotate-90 [stroke-linecap:round] [stroke-linejoin:round]">
              <path d="m9 18 6-6-6-6" />
            </svg>
          </span>
        </summary>
        <div className="flex flex-col gap-0.5 pb-3">
          {area.firstTreated !== area.lastTreated && (
            <p className="text-xs text-fg-muted">
              First treated <time dateTime={area.firstTreated}>{formatStudioDate(area.firstTreated, timeZone)}</time>
            </p>
          )}
          <p className="flex flex-wrap gap-x-3 text-xs text-fg-muted">
            <span>Latest settings</span>
            {setup.length ? setup.map((value, i) => <span key={i}>{value}</span>) : <NotRecorded />}
          </p>
          <p className="text-xs text-fg-muted">
            Commonly recorded reaction:{" "}
            {area.commonReactionLabel ?? <NotRecorded />}
          </p>
        </div>
      </details>
      {area.latestWatchNote && (
        <p className="pb-2.5 text-xs text-blue-900 dark:text-blue-200">
          Watch note: {area.latestWatchNote}
        </p>
      )}
    </li>
  );
}

export function TreatmentIntelligenceCard({
  intelligence,
  unavailable,
  timeZone,
}: {
  intelligence: TreatmentIntelligence;
  unavailable: boolean;
  timeZone: string;
}) {
  const o = intelligence.overall;
  const visible = intelligence.areas.filter((area, i) => i < 5 || area.latestWatchNote);
  const more = intelligence.areas.filter((area, i) => i >= 5 && !area.latestWatchNote);
  return (
    <section data-testid="profile-treatment-intelligence" className={`${PROFILE_PANEL} flex flex-col gap-4`}>
      <div className="-mb-4">
        <ProfilePanelHeading
          title="Treatment intelligence"
          description="Based on recorded treatment areas and session history. Use professional judgment. This summary reflects recorded history only."
        />
      </div>

      {unavailable ? (
        <ClinicalUnavailableNotice testId="treatment-intelligence-unavailable" />
      ) : !intelligence.charted ? (
        <p className="text-sm text-fg-muted">
          No charted treatment history yet.
        </p>
      ) : (
        <>
          <div className="flex flex-wrap gap-x-6 gap-y-3">
            <Stat label="Charted sessions">{o.chartedSessions}</Stat>
            <Stat label="Minutes">
              {o.minutes != null ? num(o.minutes) : <NotRecorded />}
            </Stat>
            <Stat label="Hairs">
              {o.hairs != null ? num(o.hairs) : <NotRecorded />}
            </Stat>
            <Stat label="Hairs/min">
              {o.hairsPerMinute != null ? o.hairsPerMinute : <NotRecorded />}
            </Stat>
            <Stat label="Latest tolerance">
              {intelligence.latestToleranceRating != null ? (
                `${intelligence.latestToleranceRating}/5`
              ) : (
                <NotRecorded />
              )}
            </Stat>
          </div>

          <div data-testid="intelligence-treated-range" className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-muted">
            <span>
              First treated{" "}
              <strong className="font-semibold text-fg">
                {o.firstTreated ? <time dateTime={o.firstTreated}>{formatStudioDate(o.firstTreated, timeZone)}</time> : <NotRecorded />}
              </strong>
            </span>
            <span>
              Last treated{" "}
              <strong className="font-semibold text-fg">
                {o.lastTreated ? <time dateTime={o.lastTreated}>{formatStudioDate(o.lastTreated, timeZone)}</time> : <NotRecorded />}
              </strong>
            </span>
          </div>

          <div className="flex flex-col gap-1 text-xs text-fg-muted">
            <p>
              Commonly recorded reaction:{" "}
              {intelligence.commonReactionLabel ?? <NotRecorded />}
            </p>
            <p>
              Latest recorded reaction:{" "}
              {intelligence.latestReactionLabel ?? <NotRecorded />}
            </p>
          </div>

          {intelligence.areas.length > 0 && (
            <div>
              <h3 className="text-sm font-semibold text-fg">
                Treatment areas
              </h3>
              <ul className="mt-1 flex flex-col">
                {visible.map((a) => (
                  <AreaCard key={a.name.toLowerCase()} area={a} timeZone={timeZone} />
                ))}
              </ul>
              {more.length > 0 && (
                <details>
                  <summary className="cursor-pointer py-3 text-sm underline underline-offset-4">Show more</summary>
                  <ul>
                    {more.map((a) => <AreaCard key={a.name.toLowerCase()} area={a} timeZone={timeZone} />)}
                  </ul>
                </details>
              )}
            </div>
          )}

          {(intelligence.latestWatchNote || intelligence.latestPlan) && (
            <div className="rounded-md border border-blue-200 bg-blue-50 px-3 py-2.5 text-xs dark:border-blue-900 dark:bg-blue-950/40">
              <h3 className="font-medium text-fg">
                Notes to remember
              </h3>
              <div className="mt-1 flex flex-col gap-0.5 text-fg">
                {intelligence.latestWatchNote && (
                  <p>Watch note: {intelligence.latestWatchNote}</p>
                )}
                {intelligence.latestPlan && (
                  <p>Plan for next visit: {intelligence.latestPlan}</p>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
