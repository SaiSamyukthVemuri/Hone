"use client";

import { useState } from "react";
import { reloadPage } from "@/lib/note-drafts/reload-page";
import { useAnyUnsavedText } from "@/lib/note-drafts/unsaved-text";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { DRAFT_COPY, draftRestoredLabel, draftSavedLabel } from "@/lib/note-drafts/types";
import type { DraftState } from "@/lib/note-drafts/draft-saver";

function hhmm(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** Shown instead of autosave when the page could not read the caller's saved drafts: fixed wording, never any draft text. */
export function NoteDraftsUnavailableNotice() {
  const unsaved = useAnyUnsavedText();
  const [confirmReload, setConfirmReload] = useState(false);
  return (
    <p role="status" data-testid="note-drafts-unavailable" className="rounded-md border border-neutral-300 px-3 py-2 text-xs text-neutral-700 dark:border-neutral-700 dark:text-neutral-300">
      {DRAFT_COPY.unavailable}{" "}
      <button type="button" onClick={() => (unsaved ? setConfirmReload(true) : reloadPage())} className="min-h-[44px] px-2 font-medium underline">{DRAFT_COPY.reload}</button>
      <ConfirmDialog
        open={confirmReload}
        title={DRAFT_COPY.reloadConfirmTitle}
        description={DRAFT_COPY.reloadConfirmBody}
        confirmLabel={DRAFT_COPY.reloadConfirm}
        onConfirm={() => {
          setConfirmReload(false);
          reloadPage();
        }}
        onCancel={() => setConfirmReload(false)}
      />
    </p>
  );
}

// The honest draft states. "Draft saved" appears only after the server acknowledged that text; a failed save keeps the text and
// says so in fixed wording (no draft text in any message). "Saved" is never used here: the clinical record is the Save button's job.
export function NoteDraftStatus({
  state,
  restoredAt,
  onRetry,
  onKeepMine,
  onUseTheirs,
  onDiscard,
  onKeepAsNew,
  discardFailed = false,
  revised = false,
  busy = false,
}: {
  /** An operation of this card is out (Save, Discard): every action here is disabled, so none can start a second one or race the first. */
  busy?: boolean;
  onKeepAsNew?: () => void;
  /** The note being revised has ALREADY been revised since this draft was written: the draft can no longer be saved, only discarded. */
  revised?: boolean;
  /** The last Discard did not go through: the draft is still stored and the editor is unchanged. */
  discardFailed?: boolean;
  state: DraftState;
  restoredAt: string | null;
  onRetry: () => void;
  onKeepMine: () => void;
  onUseTheirs: () => void;
  onDiscard: () => void;
}) {
  const [confirmTheirs, setConfirmTheirs] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  let line: string | null = null;
  let tone = "text-neutral-500";
  if (state.phase === "saving") line = DRAFT_COPY.saving;
  else if (state.phase === "unsaved") line = DRAFT_COPY.unsaved;
  else if (state.phase === "saved") line = draftSavedLabel(hhmm(state.savedAt));
  else if (state.phase === "error") {
    line = DRAFT_COPY.failure;
    tone = "text-red-700";
  } else if (revised) {
    line = DRAFT_COPY.revised;
    tone = "text-red-700";
  } else if (state.phase === "cleared") {
    line = DRAFT_COPY.cleared;
    tone = "text-red-700";
  } else if (state.phase === "conflict") {
    line = DRAFT_COPY.conflict;
    tone = "text-red-700";
  } else if (restoredAt) line = draftRestoredLabel(hhmm(restoredAt));
  if (discardFailed) {
    line = DRAFT_COPY.discardFailed;
    tone = "text-red-700";
  }

  return (
    <div className="flex flex-wrap items-center gap-2 text-xs" data-testid="note-draft-status">
      {line && (
        <span role="status" aria-live="polite" className={tone}>
          {line}
        </span>
      )}
      {state.phase === "error" && (
        <button type="button" disabled={busy} onClick={onRetry} className="min-h-[44px] px-2 font-medium underline">
          Retry
        </button>
      )}
      {(state.phase === "cleared" || revised) && (
        <>
          {!revised && (
            <button type="button" disabled={busy} onClick={onKeepAsNew} className="min-h-[44px] px-2 font-medium underline">
              Keep as new draft
            </button>
          )}
          <button type="button" disabled={busy} onClick={revised ? () => setConfirmDiscard(true) : onDiscard} className="min-h-[44px] px-2 font-medium underline">
            {DRAFT_COPY.discard}
          </button>
          <ConfirmDialog
            open={confirmDiscard}
            title={DRAFT_COPY.discardConfirmTitle}
            description={DRAFT_COPY.discardConfirmBody}
            confirmLabel="Discard"
            onConfirm={() => {
              setConfirmDiscard(false);
              onDiscard();
            }}
            onCancel={() => setConfirmDiscard(false)}
          />
        </>
      )}
      {state.phase === "conflict" && (
        <>
          <button type="button" disabled={busy} onClick={onKeepMine} className="min-h-[44px] px-2 font-medium underline">
            Keep mine
          </button>
          <button type="button" disabled={busy} onClick={() => setConfirmTheirs(true)} className="min-h-[44px] px-2 font-medium underline">
            Use theirs
          </button>
          <ConfirmDialog
            open={confirmTheirs}
            title="Use the other window's draft?"
            description="Your version stays on screen until you dismiss it."
            confirmLabel="Use theirs"
            onConfirm={() => {
              setConfirmTheirs(false);
              onUseTheirs();
            }}
            onCancel={() => setConfirmTheirs(false)}
          />
        </>
      )}
      {!revised && (restoredAt || state.phase === "saved") && (
        <button type="button" disabled={busy} onClick={onDiscard} className="min-h-[44px] px-2 font-medium underline">
          {DRAFT_COPY.discard}
        </button>
      )}
    </div>
  );
}
