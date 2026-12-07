import type { MachineMode, MachineProfile } from "./profile-contract";

export type UnsupportedMode = { key: string; label: string; reason: string };

export function unsupportedModes(profile: MachineProfile): UnsupportedMode[] {
  return profile.modes
    .filter((m) => m.availability !== "active")
    .map((m) => ({ key: m.key, label: m.nativeLabel, reason: reasonFor(profile, m) }));
}

function reasonFor(profile: MachineProfile, mode: MachineMode): string {
  if (mode.captureHold) return mode.captureHold;
  const q = profile.openQuestions.find((x) => x.blocks.some((t) => t === "*" || t === mode.key || t.startsWith(`${mode.key}.`)));
  if (q) return q.question;
  return "Not supported yet: this mode has not been confirmed for charting.";
}
