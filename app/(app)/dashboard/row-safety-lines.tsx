import type { ReactNode } from "react";
import { CLINICAL_UNAVAILABLE_HEADLINE } from "@/components/clinical-unavailable-notice";

type RowPin = { id: string; text: string };

export function RowPinnedNotes<Pin extends RowPin>({ pinnedNotes, renderNote, addNote }: {
  pinnedNotes: readonly Pin[] | null;
  renderNote?: (note: Pin) => ReactNode;
  addNote?: ReactNode;
}) {
  const hasNotes = !!pinnedNotes?.length;
  if (!hasNotes && !addNote) return null;
  return (
    <section aria-label={hasNotes ? "Pinned notes" : undefined} className={hasNotes ? "mt-1 min-w-0 rounded-md border border-amber-200 border-l-2 border-l-amber-300 bg-amber-50 px-2.5 sm:group-data-[open=false]/visit:flex sm:group-data-[open=false]/visit:items-baseline sm:group-data-[open=false]/visit:gap-3 dark:border-amber-800 dark:bg-amber-950/30" : undefined}>
      <div className={hasNotes ? "flex flex-wrap items-center justify-between gap-x-2" : undefined}>
        {hasNotes && <span className="whitespace-nowrap text-xs font-semibold text-amber-900 dark:text-amber-200">Pinned notes</span>}
        {addNote}
      </div>
      {pinnedNotes && hasNotes && <ul className="divide-y divide-amber-200/70 dark:divide-amber-800">
        {pinnedNotes.map(note => (
          <li key={note.id} className="min-w-0 whitespace-pre-wrap break-words py-0.5 text-sm leading-snug text-amber-950 dark:text-amber-100">
            {renderNote ? renderNote(note) : note.text}
          </li>
        ))}
      </ul>}
    </section>
  );
}

export function RowSafetyLines({
  pinnedNotes,
  unavailable,
  allergies,
  caution,
  moreCautions = [],
  cautionSource,
}: {
  pinnedNotes: ReadonlyArray<{ id: string; text: string }> | null;
  unavailable: boolean;
  allergies?: string | null;
  caution: string | null;
  moreCautions?: readonly string[];
  cautionSource?: string | null;
}) {
  return (
    <>
      <RowPinnedNotes pinnedNotes={pinnedNotes} />
      {unavailable && (
        <span data-testid="today-row-unavailable" className="mt-1 block text-xs text-neutral-500">
          {CLINICAL_UNAVAILABLE_HEADLINE}
        </span>
      )}
      {allergies && (
        <span data-testid="today-row-allergies" className="mt-1 block w-fit max-w-full whitespace-pre-wrap break-words rounded-md bg-rose-100 px-2 py-0.5 text-xs font-medium text-rose-900 dark:bg-rose-900/40 dark:text-rose-200">
          Allergies: {allergies}
        </span>
      )}
      {caution && (
        <span
          data-testid="today-row-caution"
          className="mt-1 block whitespace-pre-wrap break-words text-xs text-rose-900 dark:text-rose-200"
          title={caution}
        >
          Caution: {caution}
          {moreCautions.map((line) => (
            <span key={line} data-testid="today-row-more-caution" className="mt-0.5 block">Caution: {line}</span>
          ))}
          {cautionSource && (
            <span data-testid="today-row-caution-source" className="mt-0.5 block text-[11px] text-neutral-500 dark:text-neutral-400">
              {cautionSource}
            </span>
          )}
        </span>
      )}
    </>
  );
}

export function RowLastTreatment({ summary }: { summary: string | null }) {
  if (!summary) return null;
  return (
    <span
      data-testid="dashboard-memory-compact"
      className="block whitespace-pre-wrap break-words group-has-[[data-prior-visible=true]]/visit:hidden text-sm text-neutral-600 dark:text-neutral-400"
    >
      <span className="font-medium text-neutral-500">Last treatment: </span>
      {summary}
    </span>
  );
}
