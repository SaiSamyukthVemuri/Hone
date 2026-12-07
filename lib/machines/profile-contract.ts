export type ProfileLevelBlock = "*" | "@frequency";

export type VerificationState =
  | "unverified"
  /** Source material exists and was located, but the specific claim is not yet readable (e.g. a 403 manual). */
  | "pending-evidence"
  /** Manufacturer or manufacturer-authored material read and recorded below. */
  | "manufacturer-documented"
  /** Documented AND confirmed against the studio's physical unit. */
  | "device-confirmed";

export type ProfileAvailability =
  | "active"
  /** Described here, deliberately NOT offered: evidence incomplete for this exact model. */
  | "blocked"
  /** Kept so historical rows still render, never offered for new capture. */
  | "legacy-only";

export type EvidenceRef = {
  id: string;
  kind:
    | "manufacturer-manual"
    | "manufacturer-authored-manual-mirror"
    | "manufacturer-brochure"
    | "manufacturer-product-page"
    | "manufacturer-comparison-matrix"
    | "designer-first-hand-account"
    | "practitioner-report"
    | "studio-device-photo";
  url?: string;
  locator?: string;
  consultedOn: string;
  establishes: string;
  doesNotEstablish?: string;
};

export type OpenQuestion = {
  id: string;
  question: string;
  resolvedBy: string;
  blocks: Array<string | ProfileLevelBlock>;
};

export type AbsenceReason =
  | "not-recorded"
  /** The field does not exist for this profile/mode combination. */
  | "not-applicable"
  /** The machine displayed it but the practitioner could not read it. */
  | "not-legible";

export type ReadingValue =
  | { kind: "value"; value: number }
  | { kind: "text"; value: string }
  | { kind: "absent"; reason: AbsenceReason };

export type ObservationSource =
  | "practitioner-entered"
  /** Read off the machine's own display. */
  | "machine-displayed"
  /** The machine calculated it from other settings; not independently set. */
  | "device-computed"
  /** A practitioner's after-the-fact estimate. Honest, and weaker. */
  | "estimated";

export type ConstraintClass =
  | "recommended-protocol"
  /** Printed in a specification or manual. Advisory; may raise a discrepancy note. */
  | "published-specification"
  /** The machine physically cannot be set outside this. May refuse input. */
  | "hardware-enforced";

export type NumericRange = {
  min?: number;
  max?: number;
  step?: number;
  class: ConstraintClass;
  evidence: string;
  discrepancy?: string;
};

export type FieldQuantity =
  | "current"
  | "duration"
  | "intensity"
  | "frequency"
  | "count"
  | "percentage"
  | "energy-display"
  | "preset-identifier"
  | "configuration";

export type NativeUnit =
  | "µA"
  | "mA"
  | "s"
  | "ms"
  | "min"
  | "%"
  | "MHz"
  | "count"
  | "device-display"
  | "none";

export type UnverifiedAspect = "label" | "unit" | "decimals" | "editability";

export type MachineField = {
  valueKind?: "number" | "text" | "choice";
  choices?: string[];
  key: string;
  nativeLabel: string;
  quantity: FieldQuantity;
  unit: NativeUnit;
  decimals: number;
  optional: boolean;
  expectedSource: ObservationSource;
  editable: boolean;
  ranges?: NumericRange[];
  verification: VerificationState;
  unverified?: UnverifiedAspect[];
  evidence: string[];
  note?: string;
};

export type ModeStage = {
  key: string;
  nativeLabel: string;
  fields: MachineField[];
  note?: string;
};

export type ChannelStructure = {
  count: number;
  nativeLabel: string;
  associationRequired: boolean;
  supportsDistinctSettingGroups: boolean;
  verification: VerificationState;
  evidence: string[];
  note?: string;
};

export type MachineMode = {
  captureHold?: string;
  key: string;
  nativeLabel: string;
  family: "thermolysis" | "galvanic" | "blend" | "adjunct";
  fields: MachineField[];
  stages: ModeStage[];
  requiresInstalledOption?: string;
  availability: ProfileAvailability;
  verification: VerificationState;
  evidence: string[];
  note?: string;
};

export type FrequencyContract =
  | { kind: "fixed"; mhz: number; verification: VerificationState; evidence: string[] }
  | {
      kind: "selectable";
      mhz: number[];
      verification: VerificationState;
      evidence: string[];
    }
  | { kind: "not-applicable" }
  | { kind: "unverified"; note: string };

export type ManufacturerFamily =
  | "Dectro/Apilus"
  | "Silhouet-Tone"
  | "Permanence/GEMM-16"
  /**
   * SYNTHETIC FIXTURES, which are not a manufacturer and must not borrow one.
   *
   * The demo profiles previously declared `Permanence/GEMM-16`, because this
   * vocabulary was closed to real families and something had to be chosen.
   * That put a false claim in a shipped fixture: a synthetic single-probe
   * model is not of the GEMM-16 family in any sense, and `family` is exactly
   * the field a reader would trust to tell them what a profile IS.
   *
   * Safe to add because nothing reads `profile.family` - it is descriptive
   * only; `mode.family` is a different field and is unaffected.
   */
  | "Synthetic/Demo";

export type MachineProfile = {
  profileId: string;
  version: number;
  family: ManufacturerFamily;
  manufacturer: string;
  model: string;
  variant?: string;
  availability: ProfileAvailability;
  verification: VerificationState;
  frequency: FrequencyContract;
  modes: MachineMode[];
  channels?: ChannelStructure;
  evidence: EvidenceRef[];
  openQuestions: OpenQuestion[];
  availabilityReason?: string;
};

export function findMode(
  profile: MachineProfile,
  modeKey: string,
): MachineMode | undefined {
  return profile.modes.find((m) => m.key === modeKey);
}

export function modeFields(
  mode: MachineMode,
): Array<{ field: MachineField; stageKey: string | null }> {
  return [
    ...mode.fields.map((field) => ({ field, stageKey: null })),
    ...mode.stages.flatMap((stage) =>
      stage.fields.map((field) => ({ field, stageKey: stage.key })),
    ),
  ];
}

export function findField(
  mode: MachineMode,
  fieldKey: string,
  stageKey?: string | null,
): MachineField | undefined {
  const match = modeFields(mode).find(
    ({ field, stageKey: s }) =>
      field.key === fieldKey &&
      (stageKey === undefined || (s ?? null) === (stageKey ?? null)),
  );
  return match?.field;
}

function highestByProfileId(
  profiles: readonly MachineProfile[],
): Map<string, MachineProfile> {
  const current = new Map<string, MachineProfile>();
  for (const p of profiles) {
    const held = current.get(p.profileId);
    if (!held || p.version > held.version) current.set(p.profileId, p);
  }
  return current;
}

export function currentProfile(
  profiles: readonly MachineProfile[],
  profileId: string,
): MachineProfile | undefined {
  return highestByProfileId(profiles).get(profileId);
}

export function recordedProfile(
  profiles: readonly MachineProfile[], profileId: string, version: number,
): MachineProfile | undefined {
  return profiles.find((p) => p.profileId === profileId && p.version === version);
}

export function activeProfiles(
  profiles: readonly MachineProfile[],
): MachineProfile[] {
  return [...highestByProfileId(profiles).values()].filter(
    (p) => p.availability === "active",
  );
}

export function activeModes(profile: MachineProfile): MachineMode[] {
  return profile.availability === "active"
    ? profile.modes.filter((m) => m.availability === "active")
    : [];
}
