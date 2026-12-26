import { PULSE_COUNT_DEFAULT, PULSE_DELAY_DEFAULT } from "@/lib/constants";
import type { GroupSubmission } from "@/lib/machines/setting-groups";
import type { RecordedReading } from "@/lib/machines/machine-queries";

export type ReusedMachineSetup = {
  identity: { deviceId: string | null; modeKey: string | null; profileId: string | null } | null;
  unitName: string | null;
  readings: readonly RecordedReading[];
  requiresEntry?: boolean;
};

export type PendingSetupIdentity = {
  deviceId: string;
  profileId: string;
  profileVersion: number;
  modeKey: string;
};

export type PendingSetup = {
  identity: PendingSetupIdentity;
  groups: GroupSubmission[];
  idempotencyKey: string;
  appliedToBlockId: string | null;
};

export const IDENTITY_CHANGED =
  "The machine or mode changed after these settings were entered, so they " +
  "have to be read off the machine again before they can be recorded.";

export const INITIAL_SAVE_UNRESOLVED =
  "Save status is not known. This treatment area may have been saved. " +
  "Press Save again without changing anything: " +
  "this save carries a retry key, so if it did save you will get that same " +
  "area back rather than a second copy of it.";

export const INITIAL_SAVE_ALREADY_SAVED =
  "This treatment area was already saved. The connection dropped before the " +
  "confirmation reached you, but the save itself completed. It is on the " +
  "chart below, and nothing was duplicated.";

export const INITIAL_SAVE_RESUME_UNKNOWN =
  "Whether this treatment area was already saved could not be checked just " +
  "now. Look at the chart below before saving again: if the area is already " +
  "there, close this form instead of saving.";

export const INITIAL_SAVE_RESUME_NEEDS_SETTINGS =
  "The machine settings for this area were entered before the page reloaded, " +
  "so they are not on screen any more. Re-enter them to save this area, or " +
  "close this form to abandon it. The area may already be on the chart " +
  "below, so check there before adding another.";

export const SETUP_GROUPS_MOVED =
  "Another save added or changed the settings groups for this treatment " +
  "while this form was open, so saving now could overwrite them. Reload the " +
  "chart and enter these settings again - nothing here has been recorded.";

export const RESUME_CHOICE_PROMPT =
  "An earlier save of this treatment area may still be finishing. Choose " +
  "whether this is that same save, or a new area you want as well.";

export const RESUME_CHOICE_RESUME = "Resume that save";

export const RESUME_CHOICE_NEW = "Start a new area as well";

export const RESUME_RECONSTRUCT_NOTICE =
  "The reload cleared everything you had entered for this area, not just the " +
  "machine settings. Only what is on screen now will be saved.";

export const RESUME_RECONSTRUCT_CONFIRM =
  "Everything I recorded for this area is back on screen";

export const WRONG_BLOCK =
  "These settings were entered for a different treatment area and cannot be " +
  "recorded against this one.";

export function prepareHandoff(
  identity: PendingSetupIdentity,
  groups: readonly GroupSubmission[],
  mint: () => string,
): PendingSetup | null {
  const withReadings = groups.filter((g) => g.readings.length > 0);
  if (withReadings.length === 0) return null;
  return {
    identity,
    groups: withReadings.map((g) => ({ ...g })),
    idempotencyKey: mint(),
    appliedToBlockId: null,
  };
}

export function identityMatches(
  pending: PendingSetup,
  current: PendingSetupIdentity,
): boolean {
  const a = pending.identity;
  return (
    a.deviceId === current.deviceId &&
    a.profileId === current.profileId &&
    a.profileVersion === current.profileVersion &&
    a.modeKey === current.modeKey
  );
}

export type HandoffDecision =
  | {
      kind: "record";
      blockId: string;
      machineId: string;
      modeKey: string;
      idempotencyKey: string;
      groups: GroupSubmission[];
    }
  | { kind: "nothing" }
  | { kind: "discard"; reason: string };

export function decideHandoff(
  pending: PendingSetup | null,
  blockId: string,
  current: PendingSetupIdentity,
): HandoffDecision {
  if (!pending) return { kind: "nothing" };
  if (!identityMatches(pending, current)) {
    return { kind: "discard", reason: IDENTITY_CHANGED };
  }
  if (pending.appliedToBlockId !== null && pending.appliedToBlockId !== blockId) {
    return { kind: "discard", reason: WRONG_BLOCK };
  }
  return {
    kind: "record",
    blockId,
    machineId: pending.identity.deviceId,
    modeKey: pending.identity.modeKey,
    idempotencyKey: pending.idempotencyKey,
    groups: pending.groups,
  };
}

export function pinToBlock(pending: PendingSetup, blockId: string): PendingSetup {
  if (pending.appliedToBlockId === blockId) return pending;
  return { ...pending, appliedToBlockId: blockId };
}

export function machineDraftHasEntries(
  draft: { groups: readonly unknown[]; blocking: string | null } | null,
): boolean {
  return draft !== null && (draft.groups.length > 0 || draft.blocking !== null);
}

export function copySourceMatchesMachine(
  kind: "none" | "legacy" | "native",
  source: { studio_machine_id?: string | null },
): boolean {
  const sourceNative = Boolean(source.studio_machine_id);
  if (kind === "native") return sourceNative;
  if (kind === "legacy") return !sourceNative;
  return true;
}

export function copyPatchForMachine<P extends Record<string, unknown>>(
  kind: "none" | "legacy" | "native",
  patch: P,
): P {
  if (kind !== "native") return patch;
  return {
    ...patch,
    mode: "",
    apilusModality: "",
    energyLevel: "",
    machineFrequency: "",
    thermolysisIntensityPercent: "",
    thermolysisDurationSeconds: "",
    galvanicMa: "",
    galvanicDurationSeconds: "",
    unitsOfLye: "",
    pulseCount: String(PULSE_COUNT_DEFAULT),
    pulseDelay: String(PULSE_DELAY_DEFAULT),
  };
}

export function legacySettingsEntered(draft: {
  mode: string;
  apilusModality: string;
  energyLevel: string;
  machineFrequency: string;
  thermolysisIntensityPercent: string;
  thermolysisDurationSeconds: string;
  galvanicMa: string;
  galvanicDurationSeconds: string;
  unitsOfLye: string;
}): boolean {
  return [
    draft.mode,
    draft.apilusModality,
    draft.energyLevel,
    draft.machineFrequency,
    draft.thermolysisIntensityPercent,
    draft.thermolysisDurationSeconds,
    draft.galvanicMa,
    draft.galvanicDurationSeconds,
    draft.unitsOfLye,
  ].some((v) => v.trim() !== "");
}

export function autoSelectHeld(
  draft: Parameters<typeof legacySettingsEntered>[0],
  defaultMachineFrequency: string | null | undefined,
  persistedMachineFrequency: string | null | undefined,
): boolean {
  const prefilledOnly =
    !(persistedMachineFrequency ?? "").trim() && draft.machineFrequency.trim() === (defaultMachineFrequency?.trim() ?? "");
  return legacySettingsEntered({ ...draft, machineFrequency: prefilledOnly ? "" : draft.machineFrequency });
}
