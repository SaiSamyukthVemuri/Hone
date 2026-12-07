export const NOTE_DRAFT_KINDS = ["consultation", "skin_hair_analysis", "budget"] as const;
export type NoteDraftKind = (typeof NOTE_DRAFT_KINDS)[number];

export type NoteDraftFields = {
  body?: string;
  areas?: string[];
  occurred_at?: string;
  budget_level?: string;
  budget_notes?: string;
};

export type NoteDraftKey = {
  clientId: string;
  kind: NoteDraftKind;
  target: string;
};

export type NoteDraftSaveResult =
  | { status: "ok"; revision: number; savedAt: string }
  /** The stored draft is live but differs: another revision, or ANOTHER lifecycle (`generation` is theirs). Always the caller's own draft. */
  | { status: "conflict"; revision: number; fields: NoteDraftFields; savedAt: string; generation: string }
  | { status: "gone" }
  /** The record was saved (a tombstone). `revision` is the tombstone's revision (0 when the revise target already has its revision). */
  | { status: "cleared"; revision: number }
  | { status: "refused" }
  | { status: "disabled" }
  | { status: "invalid" }
  | { status: "error" };

export type StoredNoteDraft = {
  key: NoteDraftKey;
  fields: NoteDraftFields;
  revision: number;
  savedAt: string;
  generation: string;
};

export const DRAFT_COPY = {
  failure: "Couldn't save the draft. Your text is still here.",
  saving: "Saving draft…",
  unsaved: "Unsaved changes",
  conflict: "Another window changed this draft.",
  cleared: "This note was saved in another window. Your text is still here.",
  revised: "This note was revised since you started this draft, so the draft can no longer be saved. You can copy your text or discard the draft.",
  discard: "Discard draft",
  discardConfirmTitle: "Discard this draft?",
  discardConfirmBody: "This draft can no longer be saved or kept anywhere else. Copy your text first if you need it.",
  latestDraftPointer: "There's also a saved draft for the latest note — use Revise to open it.",
  olderNote: "A draft for an older note was found",
  budgetFound: "A saved draft of this budget was found. Reload the page to edit it.",
  discardFailed: "Couldn't discard the draft. It is still saved.",
  unavailable: "Saved drafts couldn't be loaded, so autosave is off for now. Reload this page before you write, so a draft you can't see isn't overwritten. You can still save a note.",
} as const;

export type NoteDraftLoad = { status: "ok"; drafts: StoredNoteDraft[] } | { status: "unavailable" };

export function draftSavedLabel(hhmm: string): string {
  return `Draft saved ${hhmm}`;
}
export function draftRestoredLabel(hhmm: string): string {
  return `Draft restored (saved ${hhmm})`;
}
export const DRAFT_MAYBE_SAVED = "This draft may already be saved — check the notes below before saving.";
export function draftMatchesSavedLabel(hhmm: string): string {
  return `This matches a note you saved at ${hhmm}. Discard this draft?`;
}

export function targetFor(kind: NoteDraftKind, supersedesNoteId: string | null): string {
  return kind === "budget" ? "current" : (supersedesNoteId ?? "new");
}
