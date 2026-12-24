import { displayArea } from "@/lib/sessions/display-area";
import { ClinicalUnavailableNotice } from "@/components/clinical-unavailable-notice";
import { EmptyState } from "@/components/ui/empty-state";
import { SectionLabel } from "@/components/ui/section-label";
import { PROFILE_PANEL, ProfilePanelHeading } from "@/components/profile-panel";
import { cx } from "@/components/ui/control-base";
import { formatStudioDate } from "@/lib/clients/last-visit";
import type { BeforeToday } from "@/lib/sessions/before-today";
import {
  IMPORTED_PROVENANCE_NOTE,
  type ImportedMemoryList,
} from "@/lib/imported-treatment-memory";

function Chip({ children }: { children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center rounded-full border border-line bg-surface-sunken px-2.5 py-0.5 text-xs text-fg-muted">
      {children}
    </span>
  );
}

export function RememberToday({
  briefing,
  className,
  timeZone,
}: {
  briefing: BeforeToday;
  className?: string;
  timeZone: string;
}) {
  return (
    <div data-testid="remember-today" className={cx("flex min-w-0 flex-col gap-2 rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 text-blue-900 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-100", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SectionLabel
          as="h3"
          tone="inherit"
          className="inline-flex items-center gap-1.5 font-semibold text-info-fg dark:text-blue-300"
        >
          <BookmarkIcon />
          Remember for today
        </SectionLabel>
        <span className="text-[11px] text-info-fg/80 dark:text-blue-300/80">Next-visit reminder</span>
      </div>
      <div className="flex flex-col gap-1 text-sm text-blue-950 dark:text-blue-100">
        {briefing.unavailable ? (
          <ClinicalUnavailableNotice testId="remember-today-unavailable" />
        ) : !briefing.hasHistory ? (
          <p className="text-blue-900/70 dark:text-blue-200/70">
            No next-visit reminder yet. It comes from the last charted treatment.
          </p>
        ) : briefing.remember.hasNotes ? (
          <>
            {briefing.remember.watchLines.map((line) => (
              <p key={line} className="break-words">
                <span className="font-medium">Watch:</span> {line}
              </p>
            ))}
            {briefing.remember.plan && (
              <p className="whitespace-pre-wrap break-words">
                <span className="font-medium">For next visit:</span>{" "}
                {briefing.remember.plan}
              </p>
            )}
          </>
        ) : (
          <p className="text-blue-900/70 dark:text-blue-200/70">
            No watch or plan notes recorded from the last treatment.
          </p>
        )}
      </div>
      {!briefing.unavailable && briefing.remember.hasNotes && briefing.remember.sourceStartedAt && (
        <p data-testid="remember-today-source" className="mt-auto text-[11px] text-info-fg/80 dark:text-blue-300/80">
          From the previous treatment ·{" "}
          <time dateTime={briefing.remember.sourceStartedAt}>{formatStudioDate(briefing.remember.sourceStartedAt, timeZone)}</time>
        </p>
      )}
    </div>
  );
}

export function BeforeTodayCard({
  briefing,
  importedMemory,
  showRemember = true,
  showReminders = true,
  timeZone,
}: {
  timeZone: string;
  briefing: BeforeToday;
  importedMemory?: ImportedMemoryList;
  showRemember?: boolean;
  showReminders?: boolean;
}) {
  const last = briefing.lastTreated;
  const setup = briefing.setup;
  const response = briefing.response;

  return (
    <section className="flex flex-col gap-4 rounded-lg border border-line p-5">
      <header>
        <h2 className="text-sm font-medium uppercase tracking-wider text-neutral-500">
          Before today
        </h2>
        <p className="mt-1 text-xs text-neutral-500">
          Key reminders from recorded history before starting this client. Use
          professional judgment. This reflects recorded history only.
        </p>
      </header>

      {briefing.unavailable ? (
        <div className="flex flex-col gap-4">
          <ClinicalUnavailableNotice testId="before-today-unavailable" />
          {showReminders && briefing.reminders.length > 0 && (
            <div>
              <SectionLabel size="caption" as="h3">Client record reminders</SectionLabel>
              <ul className="mt-1 list-disc pl-5 text-sm text-neutral-700 dark:text-neutral-300">
                {briefing.reminders.map((r) => (
                  <li key={r} className="break-words">
                    {r}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      ) : !briefing.hasHistory ? (
        <EmptyState
          title="No charted treatment history yet."
          description="Treatment memory will appear here after the first charted session. Use intake, consultation notes, and professional judgment."
        />
      ) : (
        <div className="flex flex-col gap-4">
          {showRemember && <RememberToday briefing={briefing} timeZone={timeZone} />}

          {last && (
            <div>
              <SectionLabel size="caption" as="h3">Last treatment</SectionLabel>
              <p className="mt-1 text-sm">
                <span className="text-neutral-500">Treatment area: </span>
                {last.areasLine ? (
                  <span className="break-words font-medium">
                    {last.areasLine}
                  </span>
                ) : (
                  <span className="text-neutral-400">Area not recorded</span>
                )}{" "}
                · <time dateTime={last.startedAt}>{formatStudioDate(last.startedAt, timeZone)}</time>
              </p>
              {setup?.areaName && (
                <p className="mt-1.5 text-xs text-neutral-500">
                  Latest recorded setup: {setup.areaName}
                </p>
              )}
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                <Chip>
                  <span className="capitalize">{last.modality}</span>
                </Chip>
                {setup?.frequency && <Chip>{setup.frequency}</Chip>}
                {setup?.modeLabel && <Chip>{setup.modeLabel}</Chip>}
                {setup?.probe && <Chip>{setup.probe}</Chip>}
                {last.probeLot && <Chip>Lot {last.probeLot}</Chip>}
                {setup?.energyLevel != null && (
                  <Chip>EL {setup.energyLevel}</Chip>
                )}
                {last.minutes != null && <Chip>{last.minutes} min</Chip>}
              </div>
              {!setup && !last.probeLot && last.minutes == null && (
                <p className="mt-1 text-sm text-neutral-400">
                  Setup not recorded
                </p>
              )}
            </div>
          )}

          <div>
            <SectionLabel size="caption" as="h3">Client response (last recorded)</SectionLabel>
            {response.hasAny ? (
              <>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {response.toleranceRating != null && (
                    <Chip>Tolerance {response.toleranceRating}/5</Chip>
                  )}
                  {response.reactionLabel && (
                    <Chip>{response.reactionLabel}</Chip>
                  )}
                </div>
                {response.reactionNotes && (
                  <p className="mt-1.5 whitespace-pre-wrap break-words text-sm text-neutral-700 dark:text-neutral-300">
                    {response.reactionNotes}
                  </p>
                )}
              </>
            ) : (
              <p className="mt-1 text-sm text-neutral-400">Not recorded</p>
            )}
          </div>

          {showReminders && (
            <div>
              <SectionLabel size="caption" as="h3">Record reminders</SectionLabel>
              {briefing.reminders.length === 0 ? (
                <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">
                  Procedure record looks complete based on recorded fields.
                </p>
              ) : (
                <ul className="mt-1 list-disc pl-5 text-sm text-neutral-700 dark:text-neutral-300">
                  {briefing.reminders.map((r) => (
                    <li key={r} className="break-words">
                      {r}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}

      {importedMemory?.hasItems && <ImportedMemoryBlock importedMemory={importedMemory} />}
    </section>
  );
}

function ImportedMemoryBlock({ importedMemory }: { importedMemory: ImportedMemoryList }) {
  return (
        <div className="rounded-md border border-amber-200 bg-amber-50/60 px-4 py-3 dark:border-amber-900 dark:bg-amber-950/30">
          <SectionLabel size="caption" as="h3">Imported treatment memory</SectionLabel>
          <p className="mt-1 text-xs text-neutral-500">
            History imported from paper, Jane, or a spreadsheet.{" "}
            {IMPORTED_PROVENANCE_NOTE}
          </p>

          <ul className="mt-2 flex flex-col divide-y divide-line">
            {importedMemory.items.map((m) => (
              <li key={m.id} className="py-2.5 first:pt-1">
                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs text-neutral-500">
                  <span className="font-medium text-neutral-700 dark:text-neutral-300">
                    {m.sourceLabel}
                  </span>
                  <span>· {m.dateLabel}</span>
                  {m.treatmentAreaText && (
                    <span className="font-medium text-neutral-700 dark:text-neutral-300">
                      · Imported area: {displayArea(m.treatmentAreaText)}
                    </span>
                  )}
                </div>
                {(m.modality ||
                  m.methodOrMachine ||
                  m.probeType ||
                  m.probeSize ||
                  m.probeLot ||
                  m.toleranceText ||
                  m.reactionText ||
                  m.aftercareMarked === true) && (
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {m.modality && <Chip>{m.modality}</Chip>}
                    {m.methodOrMachine && <Chip>{m.methodOrMachine}</Chip>}
                    {m.probeType && <Chip>{m.probeType}</Chip>}
                    {m.probeSize && <Chip>{m.probeSize}</Chip>}
                    {m.probeLot && <Chip>Lot {m.probeLot}</Chip>}
                    {m.toleranceText && <Chip>Tolerance {m.toleranceText}</Chip>}
                    {m.reactionText && <Chip>{m.reactionText}</Chip>}
                    {m.aftercareMarked === true && <Chip>Aftercare marked</Chip>}
                  </div>
                )}
                {m.cautionNote && (
                  <p className="mt-1 whitespace-pre-wrap break-words text-sm text-neutral-700 dark:text-neutral-300">
                    <span className="font-medium">Caution:</span> {m.cautionNote}
                  </p>
                )}
                {m.nextVisitNote && (
                  <p className="mt-1 whitespace-pre-wrap break-words text-sm text-neutral-700 dark:text-neutral-300">
                    <span className="font-medium">For next visit:</span>{" "}
                    {m.nextVisitNote}
                  </p>
                )}
                {m.importedNote && (
                  <p className="mt-1 whitespace-pre-wrap break-words text-sm text-neutral-600 dark:text-neutral-400">
                    {m.importedNote}
                  </p>
                )}
              </li>
            ))}
          </ul>
          {importedMemory.totalFound > importedMemory.items.length && (
            <p className="mt-2 text-xs text-neutral-500">
              Showing the latest {importedMemory.items.length} of{" "}
              {importedMemory.totalFound} imported records.
            </p>
          )}
          <p className="mt-2 text-xs text-neutral-400">
            Review against the original record if needed.
          </p>
        </div>
  );
}

export function ImportedTreatmentMemoryPanel({ importedMemory }: { importedMemory: ImportedMemoryList }) {
  if (!importedMemory.hasItems) return null;
  return (
    <section data-testid="profile-imported-memory" className={`${PROFILE_PANEL} flex flex-col`}>
      <ProfilePanelHeading title="Earlier history" description="Treatment records brought into Hone" />
      <ImportedMemoryBlock importedMemory={importedMemory} />
    </section>
  );
}

function BookmarkIcon() {
  return (
    <svg aria-hidden viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M19 21l-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
    </svg>
  );
}
