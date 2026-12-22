"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { IntakeStatus } from "@/lib/types/database";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { markIntakeReviewedAction, saveIntakeNotesAction } from "./actions";

type Props = {
  intakeId: string;
  clientId: string;
  initialNotes: string | null;
  status: IntakeStatus;
  reviewAvailable?: boolean;
  reviewedAtIso?: string | null;
  reviewedByName?: string | null;
  changesSummary?: string | null;
};

export function IntakeReviewForm({
  intakeId,
  clientId,
  initialNotes,
  status,
  reviewAvailable = true,
  reviewedAtIso = null,
  reviewedByName = null,
  changesSummary = null,
}: Props) {
  const router = useRouter();
  const [notes, setNotes] = useState(initialNotes ?? "");
  const [error, setError] = useState<string | null>(null);
  const [errorSource, setErrorSource] = useState<"review" | "notes" | null>(
    null,
  );
  const [savedHint, setSavedHint] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [isPending, startTransition] = useTransition();
  const inFlight = useRef(false);

  function buildFormData(): FormData {
    const fd = new FormData();
    fd.set("intake_id", intakeId);
    fd.set("client_id", clientId);
    fd.set("practitioner_notes", notes);
    return fd;
  }

  function onNotesChange(value: string) {
    setNotes(value);
    if (savedHint) setSavedHint(null);
  }

  function saveNotes() {
    if (inFlight.current) return;
    inFlight.current = true;
    setError(null);
    setErrorSource(null);
    setSavedHint(null);
    startTransition(async () => {
      try {
        const res = await saveIntakeNotesAction(buildFormData());
        if (!res.ok) {
          setError(res.error);
          setErrorSource("notes");
          return;
        }
        setSavedHint("Notes saved.");
      } finally {
        inFlight.current = false;
      }
    });
  }

  function confirmReview() {
    if (!reviewAvailable) return;
    if (inFlight.current) return;
    inFlight.current = true;
    setError(null);
    setErrorSource(null);
    setSavedHint(null);
    startTransition(async () => {
      try {
        const res = await markIntakeReviewedAction(buildFormData());
        if (!res.ok) {
          setError(res.error);
          setErrorSource("review");
          setConfirmOpen(false);
          router.refresh();
          return;
        }
        setConfirmOpen(false);
        router.refresh();
      } finally {
        inFlight.current = false;
      }
    });
  }

  const displayedError =
    error && errorSource === "review" && status === "reviewed"
      ? "This intake was already reviewed. The current record is shown below."
      : error;

  return (
    <div id="intake-review" className="flex scroll-mt-20 flex-col gap-3 rounded-lg border border-neutral-200 bg-white p-5 dark:border-neutral-800 dark:bg-neutral-950">
      <h2 className="text-sm font-medium uppercase tracking-wider text-neutral-500">
        Practitioner notes
      </h2>

      <textarea
        value={notes}
        onChange={(e) => onNotesChange(e.target.value)}
        rows={4}
        aria-label="Practitioner notes"
        placeholder="Notes for your own records (not visible to the client)."
        className="w-full rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm leading-relaxed focus:border-neutral-900 focus:outline-none dark:border-neutral-700 dark:bg-neutral-950"
      />

      {displayedError && (
        <p className="text-xs text-red-700" role="alert" data-testid="intake-review-error">
          {displayedError}
        </p>
      )}
      {savedHint && (
        <p className="text-xs text-neutral-500" data-testid="intake-review-hint">
          {savedHint}
        </p>
      )}

      {status === "in_progress" && (
        <p
          className="rounded-md border border-neutral-300 bg-neutral-50 p-3 text-xs text-neutral-700 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-300"
          data-testid="intake-review-blocked-notice"
        >
          The client must submit this intake before it can be marked reviewed.
        </p>
      )}

      {status === "reviewed" && (
        <p
          className="rounded-md border border-neutral-300 bg-neutral-50 p-3 text-xs text-neutral-700 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-300"
          data-testid="intake-reviewed-state"
        >
          {
}
          Reviewed
          {reviewedAtIso ? (
            <>
              {" on "}
              <FormattedDateTime iso={reviewedAtIso} />
            </>
          ) : null}
          {reviewedByName ? ` by ${reviewedByName}` : ""}.
        </p>
      )}

      {changesSummary && (
        <p className="text-sm text-fg" data-testid="intake-review-changes">
          {changesSummary}{" "}
          <a href="#intake-changes" className="inline-flex min-h-11 items-center font-medium underline underline-offset-2">
            See what changed
          </a>
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={saveNotes}
          disabled={isPending}
          data-testid="intake-save-notes"
          className="inline-flex min-h-[44px] items-center justify-center rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-700 disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-950"
        >
          Save notes
        </button>

        {status === "submitted" && (
          <button
            type="button"
            onClick={() => {
              setError(null);
              setErrorSource(null);
              setSavedHint(null);
              setConfirmOpen(true);
            }}
            disabled={isPending || !reviewAvailable}
            data-testid="intake-mark-reviewed"
            className="inline-flex min-h-[44px] items-center justify-center rounded-md bg-neutral-900 px-3 py-2 text-sm text-white hover:bg-neutral-800 disabled:opacity-60 dark:bg-white dark:text-neutral-900 dark:hover:bg-neutral-200"
          >
            Mark reviewed
          </button>
        )}
      </div>

      <ConfirmDialog
        open={confirmOpen}
        title="Mark this intake reviewed?"
        description={`${changesSummary ? `${changesSummary} ` : ""}Hone will record you as the reviewer and stamp the current time. This is kept as part of the client's clinical record.`}
        confirmLabel="Mark reviewed"
        busyLabel="Marking reviewed…"
        pending={isPending}
        onConfirm={confirmReview}
        onCancel={() => {
          if (isPending) return;
          setConfirmOpen(false);
        }}
      />
    </div>
  );
}
