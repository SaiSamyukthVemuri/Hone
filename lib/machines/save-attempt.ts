export type SaveOutcome =
  | {
      kind: "saved";
      groups: number;
      readings: number;
      reused: boolean;
    }
  | { kind: "refused"; error?: string }
  /**
   * The transport failed, so the server's answer is unknown.
   *
   * NOT a failure. The write may well have committed; the answer was lost on
   * the way back. The only safe response is a retry carrying the same key.
   */
  | { kind: "unknown" };

export type SaveState = {
  key: string | null;
  captures: number;
  recorded: boolean;
  unresolved: boolean;
  message: string | null;
};

export function initialSaveState(): SaveState {
  return {
    key: null,
    captures: 0,
    recorded: false,
    unresolved: false,
    message: null,
  };
}

export const UNKNOWN_NOTE =
  "The connection failed, so whether these settings were recorded is not " +
  "known - they may have been. Press Save again: this save carries a retry " +
  "key, so if it did record, saving again returns the same capture rather " +
  "than recording it twice.";

export const REUSED_NOTE =
  "These settings were already recorded - the earlier save did commit, and " +
  "its answer was lost. Nothing was recorded twice.";

export const SAVED_NOTE = "Saved to this treatment.";

export const REFUSED_NOTE = "Could not save those settings.";

export function keyForSave(state: SaveState, mint: () => string): string {
  return state.key ?? mint();
}

export function canEditDraft(state: SaveState, inFlight: boolean): boolean {
  return !inFlight && !state.unresolved && !state.recorded;
}

export function canSubmit(state: SaveState): boolean {
  return !state.recorded;
}

export function outcomeFromRecordResult(
  out: {
    ok: boolean;
    code?: string;
    error?: string;
    captures?: number;
    written?: number;
    reused?: boolean;
  },
  sentGroups: number,
): SaveOutcome {
  if (out.ok) {
    return {
      kind: "saved",
      groups: out.captures ?? sentGroups,
      readings: out.written ?? 0,
      reused: out.reused === true,
    };
  }
  if (out.code === "unknown") return { kind: "unknown" };
  return { kind: "refused", error: out.error };
}

export function afterOutcome(
  state: SaveState,
  key: string,
  outcome: SaveOutcome,
): SaveState {
  switch (outcome.kind) {
    case "saved":
      return {
        key: null,
        captures: state.captures + outcome.groups,
        recorded: true,
        unresolved: false,
        message: outcome.reused ? REUSED_NOTE : SAVED_NOTE,
      };
    case "refused":
      return {
        key,
        captures: state.captures,
        recorded: state.recorded,
        unresolved: state.unresolved,
        message: outcome.error ?? REFUSED_NOTE,
      };
    case "unknown":
      return {
        key,
        captures: state.captures,
        recorded: state.recorded,
        unresolved: true,
        message: UNKNOWN_NOTE,
      };
  }
}

export function afterDraftChanged(state: SaveState): SaveState {
  if (state.unresolved) return state;
  if (state.key === null && state.message === null) return state;
  return { ...state, key: null, message: null };
}

export function afterRecordAnother(state: SaveState): SaveState {
  return { ...initialSaveState(), captures: state.captures };
}

export function isDefinitiveDatabaseAnswer(
  error: { code?: string | null } | null | undefined,
): boolean {
  const code = error?.code?.trim() ?? "";
  if (code === "") return false;
  if (/^[0-9A-Z]{5}$/.test(code)) return true;
  return code.startsWith("PGRST");
}

export function isMissingCommand(
  error: { code?: string | null } | null | undefined,
): boolean {
  const code = error?.code?.trim() ?? "";
  return code === "PGRST202" || code === "42883";
}

export const MACHINE_CHOICE_NOT_STORABLE_YET =
  "Can't save the machine choice yet. Your charting is not affected: save the area without it for now.";
