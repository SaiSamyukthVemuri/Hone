"use client";

import { useState, useTransition } from "react";
import { unstable_rethrow, useRouter } from "next/navigation";
import { actionFailureMessage } from "@/lib/actions/action-result";
import {
  loadLatestAppointmentNotesAction,
  setAppointmentNotesAction,
  type AppointmentNotesSaveResult,
} from "./appointment-repair-actions";
import { MAX_APPOINTMENT_NOTES_LENGTH } from "./appointment-repair-contract";

export type AppointmentNotesEditorProps = {
  appointmentId: string;
  notes: string | null;
};

type Conflict =
  | { stage: "reload" }
  | { stage: "review" | "rebased"; latest: string | null };

type EditSession = {
  appointmentId: string;
  draft: string;
  expectedNotes: string | null;
  conflict: Conflict | null;
};

export function AppointmentNotesEditor({
  appointmentId,
  notes,
}: AppointmentNotesEditorProps) {
  const router = useRouter();
  const [session, setSession] = useState<EditSession | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const edit = session?.appointmentId === appointmentId ? session : null;
  const conflict = edit?.conflict;
  const mustReview = conflict != null && conflict.stage !== "rebased";
  const tooLong = (edit?.draft.trim().length ?? 0) > MAX_APPOINTMENT_NOTES_LENGTH;

  function beginEdit() {
    setError(null);
    setSession({ appointmentId, draft: notes ?? "", expectedNotes: notes, conflict: null });
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!edit || pending || mustReview || tooLong) return;
    setError(null);
    startTransition(async () => {
      const res = await setAppointmentNotesAction({
        appointmentId,
        notes: edit.draft,
        expectedNotes: edit.expectedNotes,
      }).catch((error: unknown): AppointmentNotesSaveResult => {
        unstable_rethrow(error);
        return { ok: false, error: actionFailureMessage(error, "The notes did not save. Your text is still here. Check your connection and that you are signed in, then try again.") };
      });
      if (!res.ok) {
        if (res.code === "notes_changed") {
          setSession((current) => current === edit ? { ...edit, conflict: { stage: "reload" } } : current);
        }
        setError(res.error);
        return;
      }
      setSession((current) => current === edit ? null : current);
      router.refresh();
    });
  }

  function loadLatest() {
    if (!edit || pending) return;
    setError(null);
    startTransition(async () => {
      const result = await loadLatestAppointmentNotesAction(appointmentId).catch((error: unknown) => {
        unstable_rethrow(error);
        return { ok: false as const, error: "Could not load the latest saved notes. Your text is still here. Check your connection and that you are signed in, then try again." };
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setSession((current) =>
        current === edit ? { ...edit, conflict: { stage: "review", latest: result.notes } } : current,
      );
    });
  }

  function useLatestAsBase() {
    if (!edit || conflict?.stage !== "review" || pending) return;
    setSession({
      ...edit,
      expectedNotes: conflict.latest,
      conflict: { stage: "rebased", latest: conflict.latest },
    });
  }

  return (
    <section className="rounded-lg border border-neutral-200 p-5 text-sm dark:border-neutral-800">
      <div className="flex items-start justify-between gap-3">
        <h2 className="text-xs font-medium uppercase tracking-wider text-neutral-500">
          Appointment notes
        </h2>
        {!edit && (
          <button
            type="button"
            onClick={beginEdit}
            className="text-xs font-medium text-neutral-600 underline underline-offset-2 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100"
          >
            {notes ? "Edit" : "Add notes"}
          </button>
        )}
      </div>

      {!edit ? (
        notes ? (
          <p className="mt-2 whitespace-pre-wrap text-neutral-700 dark:text-neutral-300">
            {notes}
          </p>
        ) : (
          <p className="mt-2 text-xs text-neutral-500">No notes for this appointment.</p>
        )
      ) : (
        <form onSubmit={submit} className="mt-3 flex flex-col gap-3">
          <textarea
            name="notes"
            rows={4}
            aria-label="Appointment notes"
            value={edit.draft}
            onChange={(e) => setSession({ ...edit, draft: e.target.value })}
            disabled={pending}
            placeholder="Notes about this appointment"
            className="rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950 dark:focus:border-neutral-100"
          />
          <p className="text-xs text-neutral-500">
            Leaving this empty clears the notes. Changes are recorded in the
            appointment audit history.
          </p>
          {error && (
            <p role="alert" className="text-xs text-red-700 dark:text-red-300">
              {error}
            </p>
          )}
          {conflict?.stage === "reload" && (
            <button type="button" onClick={loadLatest} disabled={pending} className="self-start underline underline-offset-2 disabled:opacity-50">
              {pending ? "Loading latest notes…" : "Load latest saved notes"}
            </button>
          )}
          {conflict && conflict.stage !== "reload" && (
            <div className="space-y-2 rounded-md border border-neutral-200 p-3 dark:border-neutral-700">
              <h3 className="font-medium">Latest saved notes</h3>
              <p className="whitespace-pre-wrap">{conflict.latest ?? "No notes are currently saved."}</p>
              <p className="text-xs text-neutral-500">
                Review the saved notes and update your draft before saving it.
              </p>
              {conflict.stage === "review" && (
                <button type="button" onClick={useLatestAsBase} className="underline underline-offset-2">
                  Use latest notes as base
                </button>
              )}
            </div>
          )}
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => {
                setSession(null);
                setError(null);
              }}
              disabled={pending}
              className="rounded-md border border-neutral-300 px-4 py-2 text-sm font-medium text-neutral-700 hover:bg-neutral-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-neutral-700 dark:text-neutral-200 dark:hover:bg-neutral-900"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={pending || tooLong || mustReview}
              className="rounded-md border border-neutral-900 bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-800 disabled:cursor-not-allowed disabled:opacity-50 dark:border-neutral-100 dark:bg-neutral-100 dark:text-neutral-900 dark:hover:bg-neutral-200"
            >
              {pending && !mustReview ? "Saving…" : "Save notes"}
            </button>
            {tooLong && (
              <span className="text-xs text-red-700 dark:text-red-300">
                Notes must be {MAX_APPOINTMENT_NOTES_LENGTH} characters or fewer.
              </span>
            )}
          </div>
        </form>
      )}
    </section>
  );
}
