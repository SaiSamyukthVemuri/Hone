import { modeFields, type MachineMode, type MachineProfile } from "./profile-contract";

export const ROUTINE_REQUIRED_INPUT_BUDGET = 6;

export function routineRequiredInputs(mode: MachineMode): number {
  return modeFields(mode).filter(({ field }) => !field.optional).length;
}

export type BudgetViolation = { profileId: string; modeKey: string; required: number };

export function budgetViolations(profiles: readonly MachineProfile[], budget = ROUTINE_REQUIRED_INPUT_BUDGET): BudgetViolation[] {
  return profiles.flatMap((p) => p.modes
    .map((m) => ({ profileId: p.profileId, modeKey: m.key, required: routineRequiredInputs(m) }))
    .filter((v) => v.required > budget));
}

export type SliceViolation = { profileId: string; modeKey: string; reason: string };

export function sliceViolations(profile: MachineProfile, options: { acceptDeviceConfirmed?: boolean } = {}): SliceViolation[] {
  const qualifies = (v: string) => v === "manufacturer-documented" || (options.acceptDeviceConfirmed === true && v === "device-confirmed");
  const out: SliceViolation[] = [];
  const evidenceIds = new Set(profile.evidence.map((e) => e.id));
  const blocked = (key: string) => profile.openQuestions.some((q) => q.blocks.some((t) => t === "*" || t === "@frequency" || t === key || t.startsWith(`${key}.`)));
  const f = profile.frequency;
  const frequencyProblem =
    f.kind === "unverified" ? "frequency is unverified"
    : (f.kind === "fixed" || f.kind === "selectable") && (f.verification === "unverified" || f.verification === "pending-evidence")
      ? `frequency verification is ${f.verification}`
      : null;
  for (const mode of profile.modes) {
    const add = (reason: string) => out.push({ profileId: profile.profileId, modeKey: mode.key, reason });
    if (frequencyProblem) add(frequencyProblem);
    if (mode.captureHold) add("capture hold");
    if (blocked(mode.key)) add("open question blocks it");
    if (!qualifies(mode.verification)) add(`mode verification is ${mode.verification}`);
    for (const { field } of modeFields(mode)) {
      if (field.unverified?.length) add(`${field.key}: unverified ${field.unverified.join(",")}`);
      if (!qualifies(field.verification)) add(`${field.key}: verification ${field.verification}`);
      if (field.ranges?.length) add(`${field.key}: enforces a range`);
      if (!field.evidence.length || field.evidence.some((id) => !evidenceIds.has(id))) add(`${field.key}: evidence missing`);
    }
  }
  return out;
}
