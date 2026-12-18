import { DashboardPriorTreatment } from "./dashboard-prior-treatment";
import Link from "next/link";
import { SectionLabel } from "@/components/ui/section-label";
import { FormattedDateTime } from "@/components/formatted-date-time";
import {
  NO_LAST_SESSION_NOTES_COPY,
  type AppointmentPrepArea,
  type AppointmentPrepMemory,
  type AreaNarrativeItem,
  type NarrativeItem,
} from "@/lib/sessions/appointment-prep-memory";

function Chip({ children }: { children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center rounded-full border border-line bg-surface-sunken px-2.5 py-0.5 text-xs text-fg-muted">
      {children}
    </span>
  );
}

function NoteText({ children }: { children: string }) {
  return (
    <p className="mt-0.5 whitespace-pre-wrap break-words text-sm text-neutral-700 dark:text-neutral-300">
      {children}
    </p>
  );
}

function AreaNoteRow({ item }: { item: AreaNarrativeItem }) {
  return (
    <li data-testid="prep-note-item">
      <p className="text-xs text-neutral-500">
        <span className="font-medium text-neutral-700 dark:text-neutral-300">
          {item.areaLabel}
        </span>
        {" · "}
        {item.label}
      </p>
      <NoteText>{item.text}</NoteText>
    </li>
  );
}

function PlainNoteRow({ item }: { item: NarrativeItem }) {
  return (
    <li data-testid="prep-note-item">
      <p className="text-xs text-neutral-500">{item.label}</p>
      <NoteText>{item.text}</NoteText>
    </li>
  );
}

function NoteGroup({
  heading,
  children,
}: {
  heading: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <p className="text-xs font-medium uppercase tracking-wider text-neutral-400">
        {heading}
      </p>
      <ul className="mt-1 flex flex-col gap-2">{children}</ul>
    </div>
  );
}

export function AppointmentPrepMemoryCard({
  clientId,
  memory,
  embedded = false,
  showFullChartLink = true,
}: {
  clientId: string;
  memory: AppointmentPrepMemory;
  embedded?: boolean;
  showFullChartLink?: boolean;
}) {
  if (embedded && !showFullChartLink) return <DashboardPriorTreatment memory={memory} />;
  const fullChartHref = `/clients/${clientId}/sessions/${memory.sessionId}`;
  const hasBlockDetail = memory.areas.length > 0;
  const { notes } = memory;

  return (
    <section
      data-testid="appointment-prep-memory"
      className={
        embedded
          ? "flex flex-col gap-4"
          : "flex flex-col gap-4 rounded-lg border border-line p-5"
      }
    >
      <header className="flex flex-col gap-1">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          {embedded ? (
            <h4 className="text-sm font-medium uppercase tracking-wider text-neutral-500">
              Last treatment
            </h4>
          ) : (
            <h2 className="text-sm font-medium uppercase tracking-wider text-neutral-500">
              Last treatment
            </h2>
          )}
          {showFullChartLink && (
            <Link
              href={fullChartHref}
              data-testid="prep-full-chart-link"
              className="text-xs font-medium text-neutral-700 hover:underline dark:text-neutral-300"
            >
              Open full chart
            </Link>
          )}
        </div>
        <p className="text-sm text-neutral-700 dark:text-neutral-300">
          <FormattedDateTime iso={memory.startedAt} format="date" />
          <span className="capitalize"> · {memory.modality}</span>
          {memory.totalMinutes != null && ` · ${memory.totalMinutes} min`}
          {memory.totalHairs != null && ` · ${memory.totalHairs} hairs`}
        </p>
        {memory.supersededByEmptySession && (
          <p
            data-testid="prep-superseded"
            className="text-xs text-neutral-500"
          >
            Most recent charted treatment. A newer session has no treatment
            details yet.
          </p>
        )}
      </header>

      {hasBlockDetail ? (
        <div>
          <SectionLabel size="caption" as="h3">Areas treated</SectionLabel>
          <p
            data-testid="prep-areas"
            className="mt-1 break-words text-sm font-medium text-neutral-900 dark:text-neutral-100"
          >
            {memory.areaHeadline ?? (
              <span className="font-normal text-neutral-400">
                Area not recorded
              </span>
            )}
          </p>
        </div>
      ) : (
        <div>
          <p
            data-testid="prep-no-blocks"
            className="text-sm text-neutral-600 dark:text-neutral-400"
          >
            {memory.blocklessNote
              ?? "This previous visit has no charted treatment areas. Open the full chart to review what was recorded."}
          </p>
          {showFullChartLink && (
            <p className="mt-2 text-xs">
              <Link
                href={fullChartHref}
                className="font-medium text-neutral-700 underline hover:text-neutral-900 dark:text-neutral-300 dark:hover:text-neutral-100"
              >
                Open full chart
              </Link>
            </p>
          )}
        </div>
      )}

      <div
        data-testid="prep-notes"
        className="border-t border-line pt-3"
      >
        <SectionLabel size="caption" as="h3">Last session notes</SectionLabel>
        {notes.hasAny ? (
          <div className="mt-1.5 flex flex-col gap-3">
            {notes.forNextVisit && (
              <div className="rounded-md border border-blue-200 bg-blue-50 px-4 py-3 dark:border-blue-900 dark:bg-blue-950/40">
                <SectionLabel
                  as="p"
                  tone="inherit"
                  className="text-blue-800 dark:text-blue-300"
                >
                  {notes.forNextVisit.label}
                </SectionLabel>
                <p
                  data-testid="prep-note-item"
                  className="mt-0.5 whitespace-pre-wrap break-words text-sm text-blue-950 dark:text-blue-100"
                >
                  {notes.forNextVisit.text}
                </p>
              </div>
            )}
            {notes.cautions.length > 0 && (
              <div className="rounded-md border border-amber-200 bg-amber-50 px-4 py-3 dark:border-amber-900 dark:bg-amber-950/40">
                <p className="text-xs font-semibold uppercase tracking-wider text-amber-800 dark:text-amber-300">
                  Watch today
                </p>
                <ul className="mt-1 flex flex-col gap-2">
                  {notes.cautions.map((item) => (
                    <li key={item.key} data-testid="prep-note-item">
                      <p className="text-xs font-medium text-amber-900 dark:text-amber-200">
                        {item.areaLabel}
                      </p>
                      <p className="mt-0.5 whitespace-pre-wrap break-words text-sm text-amber-950 dark:text-amber-100">
                        {item.text}
                      </p>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {notes.general.length > 0 && (
              <NoteGroup heading="General notes">
                {notes.general.map((item) => (
                  <PlainNoteRow key={item.key} item={item} />
                ))}
              </NoteGroup>
            )}
            {notes.responses.length > 0 && (
              <NoteGroup heading="Response notes">
                {notes.responses.map((item) => (
                  <AreaNoteRow key={item.key} item={item} />
                ))}
              </NoteGroup>
            )}
            {notes.additional.length > 0 && (
              <NoteGroup heading="Notes by area">
                {notes.additional.map((item) => (
                  <AreaNoteRow key={item.key} item={item} />
                ))}
              </NoteGroup>
            )}
          </div>
        ) : (
          <p
            data-testid="prep-notes-empty"
            className="mt-1 text-sm text-neutral-400"
          >
            {NO_LAST_SESSION_NOTES_COPY}
          </p>
        )}
      </div>

      {hasBlockDetail && (
        <div className="border-t border-line pt-3">
          <SectionLabel size="caption" as="h3">What happened</SectionLabel>
          <ul className="mt-1.5 flex flex-col gap-2">
            {memory.areas.map((area) => (
              <li
                key={area.key}
                data-testid="prep-outcome-area"
                className="text-sm"
              >
                <AreaHeading area={area} />
                {area.outcome.responseLine || area.outcome.toleranceLine ? (
                  <p className="text-neutral-700 dark:text-neutral-300">
                    {area.outcome.responseLine}
                    {area.outcome.responseLine
                      && area.outcome.toleranceLine
                      && " · "}
                    {area.outcome.toleranceLine
                      && `Tolerance ${area.outcome.toleranceLine}`}
                  </p>
                ) : null}
                <div className="mt-1 flex flex-wrap gap-1.5">
                  {area.outcome.minutes != null && (
                    <Chip>{area.outcome.minutes} min</Chip>
                  )}
                  {area.outcome.hairs != null && (
                    <Chip>{area.outcome.hairs} hairs</Chip>
                  )}
                  {area.passCount > 1 && <Chip>{area.passCount} passes</Chip>}
                  {area.outcome.numbing && (
                    <Chip>{area.outcome.numbing.label}</Chip>
                  )}
                  {area.outcome.cautionFlag && <Chip>Flagged to watch</Chip>}
                </div>
                {!area.outcomeRecorded && (
                  <p className="mt-1 text-sm text-neutral-400">Not recorded</p>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {hasBlockDetail && (
        <details open className="group border-t border-line pt-3">
          <summary className="flex min-h-[44px] cursor-pointer items-center justify-between text-xs font-medium uppercase tracking-wider text-neutral-500">
            Setup used
            <span className="text-xs font-normal normal-case tracking-normal text-neutral-400">
              <span className="group-open:hidden">Show</span>
              <span className="hidden group-open:inline">Hide</span>
            </span>
          </summary>

          <ul className="mt-2 flex flex-col divide-y divide-line">
            {memory.areas.map((area) => (
              <li
                key={area.key}
                data-testid="prep-setup-area"
                className="py-2.5 first:pt-1"
              >
                <AreaHeading area={area} />
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {area.setup.frequency && <Chip>{area.setup.frequency}</Chip>}
                  {area.setup.probeLine && <Chip>{area.setup.probeLine}</Chip>}
                  {area.setup.modeLabel && <Chip>{area.setup.modeLabel}</Chip>}
                  {area.setup.modalityLabel && (
                    <Chip>{area.setup.modalityLabel}</Chip>
                  )}
                  {area.setup.readings.map((r) => (
                    <Chip key={r.field}>{r.value}</Chip>
                  ))}
                </div>
                {area.settingsChangedDuringSession && (
                  <p
                    data-testid="prep-settings-changed"
                    className="mt-1.5 text-xs text-amber-700 dark:text-amber-400"
                  >
                    Settings changed during the session. These are the first
                    pass. Open the full chart for every pass.
                  </p>
                )}
                {!area.setupRecorded && (
                  <p className="mt-1 text-sm text-neutral-400">
                    Setup not recorded
                  </p>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function AreaHeading({ area }: { area: AppointmentPrepArea }) {
  return (
    <p
      data-testid="prep-area-label"
      className="break-words text-sm font-medium text-neutral-900 dark:text-neutral-100"
    >
      {area.areaLabel}
    </p>
  );
}
