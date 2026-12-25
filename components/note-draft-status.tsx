"use client";

import { useState } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { useStudioZone } from "@/components/studio-clock";
import { formatInZone } from "@/lib/booking/tz";
import { DRAFT_COPY, DRAFT_MAYBE_SAVED, draftMatchesSavedLabel, draftRestoredLabel, draftSavedLabel } from "@/lib/note-drafts/types";
import type { DraftSavedElsewhere } from "@/lib/note-drafts/saved-elsewhere";
import type { DraftState } from "@/lib/note-drafts/draft-saver";

function clockText(iso: string | null, zone: string): string {
  const at = new Date(iso ?? NaN);
  return Number.isNaN(at.getTime()) ? "" : formatInZone(at, zone, "en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

export function NoteDraftsUnavailableNotice() {
  return (
    <p role="status" data-testid="note-drafts-unavailable" className="rounded-md border border-neutral-300 px-3 py-2 text-xs text-neutral-700 dark:border-neutral-700 dark:text-neutral-300">
      {DRAFT_COPY.unavailable}
    </p>
  );
}

export function NoteDraftStatus({
  state,
  restoredAt,
  savedElsewhere = null,
  onRetry,
  onKeepMine,
  onUseTheirs,
  onDiscard,
  onKeepAsNew,
  discardFailed = false,
  revised = false,
  busy = false,
}: {
  busy?: boolean;
  onKeepAsNew?: () => void;
  revised?: boolean;
  discardFailed?: boolean;
  state: DraftState;
  restoredAt: string | null;
  savedElsewhere?: DraftSavedElsewhere | null;
  onRetry: () => void;
  onKeepMine: () => void;
  onUseTheirs: () => void;
  onDiscard: () => void;
}) {
  const zone = useStudioZone() ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const hhmm = (iso: string | null) => clockText(iso, zone);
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
  } else if (restoredAt) {
    line = savedElsewhere?.state === "match" ? draftMatchesSavedLabel(hhmm(savedElsewhere.at))
      : savedElsewhere?.state === "maybe" ? `${draftRestoredLabel(hhmm(restoredAt))}. ${DRAFT_MAYBE_SAVED}`
      : draftRestoredLabel(hhmm(restoredAt));
    if (savedElsewhere) tone = "text-amber-800 dark:text-amber-300";
  }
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
