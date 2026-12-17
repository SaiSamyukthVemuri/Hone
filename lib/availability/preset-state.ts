export function settlePendingPreset<T>(current: T | null, confirmed: T): T | null {
  return current === confirmed ? null : current;
}

export function presetConfirmControl<T>(
  pending: T | null,
  applying: T | null,
  daySaveInFlight: boolean,
): { label: string; disabled: boolean } {
  if (applying !== null && applying === pending) {
    return { label: "Applying…", disabled: true };
  }
  return { label: "Replace", disabled: applying !== null || daySaveInFlight };
}
