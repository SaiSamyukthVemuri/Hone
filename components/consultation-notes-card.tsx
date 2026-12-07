import Link from "next/link";
import { FormattedDateTime } from "@/components/formatted-date-time";
import type { ClinicalNoteWithAuthor } from "@/lib/types/database";
import { authorLabel } from "@/lib/attribution";

export type ConsultationNotesSummary = {
  consultation: { latest: ClinicalNoteWithAuthor | null; total: number };
  skin_hair_analysis: { latest: ClinicalNoteWithAuthor | null; total: number };
};

function NoteBlock({
  label,
  note,
  total,
  testId,
}: {
  label: string;
  note: ClinicalNoteWithAuthor;
  total: number;
  testId: string;
}) {
  return (
    <div className="flex flex-col gap-1" data-testid={testId}>
      <span className="text-xs font-medium uppercase tracking-wider text-neutral-500">
        {label}
      </span>
      <p className="whitespace-pre-wrap break-words text-sm text-neutral-800 dark:text-neutral-200">
        {note.body}
      </p>
      <p className="text-xs text-neutral-500">
        <FormattedDateTime iso={note.occurred_at} />
        {` · ${authorLabel(note.author_name)}`}
        {total > 1 ? ` · latest of ${total}` : ""}
      </p>
    </div>
  );
}

export function ConsultationNotesCard({
  clientId,
  isConsultation,
  summary,
}: {
  clientId: string | null;
  isConsultation: boolean;
  summary: ConsultationNotesSummary | null;
}) {
  if (!clientId) return null;

  const consultation = summary?.consultation.latest ?? null;
  const skinHair = summary?.skin_hair_analysis.latest ?? null;
  const hasAnyNote = !!consultation || !!skinHair;

  if (!isConsultation && !hasAnyNote) return null;

  const href = `/clients/${clientId}?tab=notes`;

  return (
    <section
      data-testid="appointment-consultation-notes"
      className="flex flex-col gap-3 rounded-lg border border-neutral-200 p-5 text-sm dark:border-neutral-800"
    >
      <h2 className="text-xs font-medium uppercase tracking-wider text-neutral-500">
        Consultation &amp; skin/hair
      </h2>

      {hasAnyNote ? (
        <div className="flex flex-col gap-4">
          {consultation && (
            <NoteBlock
              label="Consultation note"
              note={consultation}
              total={summary!.consultation.total}
              testId="appointment-consultation-note"
            />
          )}
          {skinHair && (
            <NoteBlock
              label="Skin/hair analysis"
              note={skinHair}
              total={summary!.skin_hair_analysis.total}
              testId="appointment-skin-hair-note"
            />
          )}
        </div>
      ) : (
        <p className="text-neutral-500">
          No consultation or skin/hair notes recorded for this client yet.
        </p>
      )}

      <Link
        href={href}
        data-testid={
          isConsultation
            ? "appointment-record-consultation-notes"
            : "appointment-view-consultation-notes"
        }
        className={
          isConsultation
            ? "min-h-[44px] self-start rounded-md border border-neutral-900 bg-neutral-900 px-3 py-2.5 text-xs font-medium text-white hover:bg-neutral-800 dark:border-white dark:bg-white dark:text-neutral-900 dark:hover:bg-neutral-200"
            :
              "inline-flex min-h-[44px] items-center self-start text-xs font-medium text-neutral-700 underline underline-offset-2 hover:text-neutral-900 dark:text-neutral-300"
        }
      >
        {isConsultation
          ? "Record consultation notes"
          : hasAnyNote
            ? "View all consultation & skin/hair notes"
            : "Open consultation & skin/hair"}
      </Link>
    </section>
  );
}
