"use client";

import { useRef, useState, useTransition } from "react";
import { useRegisterVisitSaver, useVisitSave, type SaveOutcome } from "@/components/charting-visit-save";
import type { NextSessionNoteResult } from "./actions";
import { NEXT_VISIT_NOTE_DRAFT, useReportVisitDraft } from "@/components/charting-visit-draft";
import { ChartLeaveGuard } from "@/components/charting-leave-guard";

type Status =
  | { kind: "idle" }
  | { kind: "dirty" }
  | { kind: "saving" }
  | { kind: "saved"; cleared: boolean }
  | { kind: "error"; message: string }
  | { kind: "stale"; message: string; latest: string; loaded: boolean };

export function NextVisitNoteForm({
  sessionId,
  clientId,
  initialNote,
  action,
}: {
  sessionId: string;
  clientId: string;
  initialNote: string;
  action: (formData: FormData) => Promise<NextSessionNoteResult>;
}) {
  const [note, setNote] = useState(initialNote);
  const [savedBase, setBase] = useState(initialNote);
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [pending, startTransition] = useTransition();
  const [edits, setEdits] = useState(0);
  const latest = useRef(initialNote);
  const outcomeUnknown = useRef(false);
  const visit = useVisitSave();
  const unsaved = status.kind === "dirty" || status.kind === "saving" || status.kind === "error" || status.kind === "stale";
  useReportVisitDraft(NEXT_VISIT_NOTE_DRAFT, {
    machine: null,
    draftAreas: [],
    unsaved,
    attention: status.kind === "error" || status.kind === "stale",
    activity: `${note.length}:${edits}`,
  });

  async function runSave(): Promise<SaveOutcome> {
    setStatus({ kind: "saving" });
    const formData = new FormData();
    formData.set("session_id", sessionId);
    formData.set("client_id", clientId);
    formData.set("next_session_note", note);
    formData.set("expected_next_session_note", savedBase);
    const sent = note;
    const result = await action(formData);
    if (result.ok) {
      setBase(sent);
      outcomeUnknown.current = false;
      if (latest.current !== sent) {
        setStatus({ kind: "dirty" });
        return { status: "held", message: "The next-visit note changed during saving. Save the newer text before finishing." };
      }
      setStatus({ kind: "saved", cleared: result.cleared });
      return { status: "saved" };
    }
    if (result.code === "stale") {
      setStatus({ kind: "stale", message: result.error, latest: result.latest, loaded: false });
      return { status: "failed", message: result.error };
    }
    setStatus({ kind: "error", message: result.error });
    return { status: "failed", message: result.error };
  }

  function guardedSave(): Promise<SaveOutcome> {
    return runSave().catch(() => {
      outcomeUnknown.current = true;
      setStatus({ kind: "error", message: "That did not save." });
      return { status: "unknown" } as SaveOutcome;
    });
  }
  function startSave(): Promise<SaveOutcome> {
    let p!: Promise<SaveOutcome>;
    startTransition(async () => {
      p = guardedSave();
      await p;
    });
    return p;
  }

  function save() {
    void startSave();
  }

  const rootRef = useRef<HTMLDivElement>(null);
  useRegisterVisitSaver("note", "Next-visit note", rootRef, () => {
    if (pending || status.kind === "saving") return Promise.resolve<SaveOutcome>({ status: "held", message: "A save is already in progress." });
    if (status.kind !== "dirty" && status.kind !== "error" && status.kind !== "stale") return Promise.resolve<SaveOutcome>({ status: "nothing" });
    return startSave();
  });

  return (
    <div ref={rootRef} className="flex flex-col gap-3">
      <ChartLeaveGuard dirty={unsaved} />
      <span data-grow={note} className="contents">
      <textarea
        rows={2}
        value={note}
        readOnly={visit?.running}
        onChange={(e) => {
          const next = e.target.value;
          latest.current = next;
          setNote(next);
          setEdits((n) => n + 1);
          setStatus({ kind: next === savedBase && !pending && !outcomeUnknown.current ? "idle" : "dirty" });
        }}
        placeholder="e.g. Upper lip: start lower and check sensitivity. Chin: continue same settings."
        className="rounded-md border border-neutral-300 bg-white px-3 py-3 text-base outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950"
      />
      </span>
      {status.kind === "stale" && status.loaded && (
        <div className="rounded-md border border-neutral-200 bg-neutral-50 px-3 py-2 text-sm dark:border-neutral-800 dark:bg-neutral-900" role="status">
          <p className="text-neutral-600 dark:text-neutral-400">Latest saved note. Saving now replaces it with your text above.</p>
          <p className="mt-1 whitespace-pre-wrap text-neutral-900 dark:text-neutral-100">{status.latest || "(empty)"}</p>
        </div>
      )}
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={save}
          disabled={pending}
          className="rounded-md border border-neutral-300 px-4 py-2 text-sm hover:bg-neutral-50 disabled:opacity-50 dark:border-neutral-700 dark:hover:bg-neutral-900"
        >
          {pending ? "Saving…" : "Save note"}
        </button>
        {status.kind === "saved" && (
          <span
            className="text-sm text-green-700 dark:text-green-400"
            role="status"
          >
            {status.cleared ? "Note cleared." : "Saved just now."}
          </span>
        )}
        {status.kind === "dirty" && (
          <span className="text-sm text-neutral-500" role="status">
            Unsaved changes
          </span>
        )}
        {status.kind === "stale" && (
          <span className="flex flex-wrap items-center gap-2 text-sm text-red-600 dark:text-red-400" role="alert">
            {status.message}
            {!status.loaded && (
              <button
                type="button"
                onClick={() => {
                  setBase(status.latest);
                  setStatus({ ...status, loaded: true });
                }}
                className="rounded-md border border-neutral-300 px-3 py-1 text-sm text-neutral-900 hover:bg-neutral-50 dark:border-neutral-700 dark:text-neutral-100 dark:hover:bg-neutral-900"
              >
                Load latest
              </button>
            )}
          </span>
        )}
        {status.kind === "error" && (
          <span className="text-sm text-red-600 dark:text-red-400" role="alert">
            {status.message}
          </span>
        )}
      </div>
    </div>
  );
}
