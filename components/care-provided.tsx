"use client";

import { useRef, useState, useTransition } from "react";
import { useRegisterVisitSaver, type SaveOutcome } from "@/components/charting-visit-save";
import { useReportVisitDraft } from "@/components/charting-visit-draft";
import { ConfirmDialog } from "@/components/confirm-dialog";
import {
  EMPTY_CARE_DRAFT,
  careDraftDirty,
  careSavePayload,
  offeredCareShortcuts,
  toggleCareRemoval,
  toggleCareShortcut,
  type CareAction,
  type CareDraft,
  type CareShortcut,
} from "@/lib/sessions/care-selection";
import { leaveDialogCopy } from "@/lib/sessions/leave-dialog-copy";
import { useUnsavedGuard } from "@/lib/sessions/use-unsaved-guard";
import type { CareSaveResult } from "@/app/(app)/clients/[id]/sessions/[sessionId]/care-actions";

type Status = { kind: "idle" } | { kind: "saving" } | { kind: "saved" } | { kind: "error"; message: string };

const CHIP = "min-h-11 rounded-full px-3 py-1.5 text-sm";
const OFFERED = `${CHIP} border border-neutral-300 bg-white text-neutral-700 hover:border-neutral-500 hover:bg-neutral-50 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-300 dark:hover:bg-neutral-900`;
const SELECTED = `${CHIP} bg-neutral-900 font-medium text-white dark:bg-white dark:text-neutral-900`;

export function CareProvided({
  sessionId,
  clientId,
  shortcuts,
  actions,
  action,
  readOnly = false,
}: {
  sessionId: string;
  clientId: string;
  shortcuts: ReadonlyArray<CareShortcut>;
  actions: ReadonlyArray<CareAction>;
  action: (formData: FormData) => Promise<CareSaveResult>;
  readOnly?: boolean;
}) {
  const [draft, setDraft] = useState<CareDraft>(EMPTY_CARE_DRAFT);
  const [confirmRemove, setConfirmRemove] = useState<CareAction | null>(null);
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [pending, startTransition] = useTransition();
  const sent = useRef<{ id: string; key: string } | null>(null);
  const rootRef = useRef<HTMLElement>(null);
  const dirty = careDraftDirty(draft);
  const saving = pending || status.kind === "saving";
  const offered = offeredCareShortcuts(shortcuts, actions, draft);
  const [leaveAttempt, setLeaveAttempt] = useState<{ proceed: () => void; dirtyCount: number } | null>(null);
  useUnsavedGuard(dirty && !readOnly, (proceed, dirtyCount) => setLeaveAttempt({ proceed, dirtyCount }));

  useReportVisitDraft("care-provided", {
    machine: null,
    draftAreas: [],
    unsaved: dirty || status.kind === "saving",
    attention: status.kind === "error",
    activity: `${[...draft.add.keys()].join(",")}|${[...draft.remove].join(",")}`,
  });

  async function runSave(): Promise<SaveOutcome> {
    setStatus({ kind: "saving" });
    const payload = careSavePayload(actions, draft);
    const key = JSON.stringify(payload);
    if (!sent.current || sent.current.key !== key) sent.current = { id: crypto.randomUUID(), key };
    const fd = new FormData();
    fd.set("session_id", sessionId);
    fd.set("client_id", clientId);
    fd.set("request_id", sent.current.id);
    fd.set("seen", JSON.stringify(payload.seen));
    fd.set("add", JSON.stringify(payload.add));
    fd.set("add_labels", JSON.stringify(payload.addLabels));
    fd.set("remove", JSON.stringify(payload.remove));
    const result = await action(fd).catch((): CareSaveResult => ({ ok: false, error: "Care provided did not save. Try again.", stale: false }));
    if (result.ok) {
      sent.current = null;
      setDraft(EMPTY_CARE_DRAFT);
      setStatus({ kind: "saved" });
      return { status: "saved" };
    }
    if (result.stale) sent.current = null;
    setStatus({ kind: "error", message: result.error });
    return { status: "failed", message: result.error };
  }

  function startSave(): Promise<SaveOutcome> {
    let p!: Promise<SaveOutcome>;
    startTransition(async () => {
      p = runSave();
      await p;
    });
    return p;
  }

  useRegisterVisitSaver("care-provided", "Care provided", rootRef, () => {
    if (pending || status.kind === "saving") return Promise.resolve<SaveOutcome>({ status: "held", message: "A save is already in progress." });
    if (!dirty) return Promise.resolve<SaveOutcome>({ status: "nothing" });
    return startSave();
  });

  if (shortcuts.length === 0 && actions.length === 0) return null;

  return (
    <section ref={rootRef} data-testid="care-provided" aria-labelledby="care-provided-heading" className="flex flex-col gap-3">
      <div>
        <h3 id="care-provided-heading" className="text-sm font-medium">Care provided</h3>
        {!readOnly && <p className="text-xs text-neutral-500">Select the care you gave. Nothing is recorded until you save.</p>}
      </div>

      {actions.length > 0 && (
        <ul className="flex flex-wrap gap-2" aria-label="Recorded care">
          {actions.map((a) => {
            const removing = draft.remove.has(a.id);
            return (
              <li key={a.id} className="flex items-center gap-1">
                <span data-testid={`care-recorded-${a.label}`} className={removing ? `${OFFERED} line-through` : SELECTED}>
                  {a.label}
                </span>
                {!readOnly && (
                  <button
                    type="button"
                    data-testid={`care-remove-${a.label}`}
                    aria-pressed={removing}
                    disabled={saving}
                    onClick={() => (removing ? setDraft((d) => toggleCareRemoval(d, a.id)) : setConfirmRemove(a))}
                    className="min-h-11 px-2 text-xs text-neutral-500 underline-offset-2 hover:underline"
                  >
                    {removing ? "Keep" : "Remove"}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {!readOnly && offered.length > 0 && (
        <div className="flex flex-wrap gap-2" role="group" aria-label="Care shortcuts">
          {offered.map((s) => {
            const selected = draft.add.has(s.id);
            return (
              <button
                key={s.id}
                type="button"
                data-testid={`care-chip-${s.label}`}
                aria-pressed={selected}
                disabled={saving}
                onClick={() => setDraft((d) => toggleCareShortcut(d, s))}
                className={selected ? SELECTED : OFFERED}
              >
                {selected ? s.label : `+ ${s.label}`}
              </button>
            );
          })}
        </div>
      )}

      <ConfirmDialog
        open={confirmRemove !== null}
        title="Remove from this visit?"
        description={confirmRemove ? `"${confirmRemove.label}" will be removed when you save. The record keeps who recorded and who removed it.` : ""}
        confirmLabel="Remove"
        cancelLabel="Keep"
        tone="danger"
        onConfirm={() => {
          if (confirmRemove) setDraft((d) => toggleCareRemoval(d, confirmRemove.id));
          setConfirmRemove(null);
        }}
        onCancel={() => setConfirmRemove(null)}
      />
      <ConfirmDialog
        open={leaveAttempt !== null}
        {...leaveDialogCopy(leaveAttempt?.dirtyCount ?? 1)}
        confirmLabel="Leave"
        cancelLabel="Stay"
        onConfirm={() => {
          setLeaveAttempt(null);
          leaveAttempt?.proceed();
        }}
        onCancel={() => setLeaveAttempt(null)}
      />

      {!readOnly && (
        <div className="flex items-center gap-3">
          <button
            type="button"
            data-testid="care-save"
            onClick={() => void startSave()}
            disabled={pending || !dirty}
            className="min-h-11 rounded-md border border-neutral-300 px-4 py-2 text-sm hover:bg-neutral-50 disabled:opacity-50 dark:border-neutral-700 dark:hover:bg-neutral-900"
          >
            {pending ? "Saving…" : "Save care provided"}
          </button>
          {dirty && status.kind !== "error" && (
            <span className="text-sm text-amber-700 dark:text-amber-400" role="status" data-testid="care-not-saved">
              Not saved yet
            </span>
          )}
          {!dirty && status.kind === "saved" && (
            <span className="text-sm text-green-700 dark:text-green-400" role="status">
              Saved just now.
            </span>
          )}
          {status.kind === "error" && (
            <span className="text-sm text-red-600 dark:text-red-400" role="alert">
              {status.message}
            </span>
          )}
        </div>
      )}
    </section>
  );
}
