export type SelectionWrite = { ok: true } | { ok: false; error?: string };

export type SelectionState = {
  selected: string | null;
  persisted: string | null;
  note: string | null;
};

export const FAILED_CLEAR_NOTE =
  "This machine is no longer selected here, but clearing it for next time failed - it is still remembered.";

export const FAILED_SET_NOTE =
  "This machine applies to this block but could not be remembered for next time.";

export function initialSelection(deviceId: string | null): SelectionState {
  return { selected: deviceId, persisted: deviceId, note: null };
}

export function restoredSelection(
  selected: string,
  persisted: string | null,
): SelectionState {
  return { selected, persisted, note: null };
}

export function unusableSelection(persisted: string, note: string): SelectionState {
  return { selected: null, persisted, note };
}

export function selectionRequested(
  prev: SelectionState,
  next: string | null,
): SelectionState {
  return { selected: next, persisted: prev.persisted, note: null };
}

export function selectionSettled(
  prev: SelectionState,
  next: string | null,
  write: SelectionWrite | null,
): SelectionState {
  if (write === null) {
    return { selected: next, persisted: prev.persisted, note: null };
  }
  if (write.ok) {
    return { selected: next, persisted: next, note: null };
  }
  return {
    selected: next,
    persisted: prev.persisted,
    note: write.error ?? (next === null ? FAILED_CLEAR_NOTE : FAILED_SET_NOTE),
  };
}
