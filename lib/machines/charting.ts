import { machineModelLabel } from "./display-name";
import {
  findMode,
  modeFields,
  type MachineField,
  type MachineMode,
  type MachineProfile,
  type NativeUnit,
  type ReadingValue,
} from "./profile-contract";
import { MACHINE_CATALOGUE, profileById, profileAtVersion } from "./catalogue";
import { isQuietOnEntry, isRetiredFromNewEntry } from "./entry-policy";
import {
  carryForwardCompatibility,
  type ValidationOutcome,
} from "./validate-reading";

export function readingsInContractOrder<T extends { stageKey: string | null; fieldKey: string }>(
  readings: readonly T[],
  mode: MachineMode | undefined,
): readonly T[] {
  if (!mode) return readings;
  const rank = new Map(modeFields(mode).map(({ field, stageKey }, index) =>
    [`${stageKey ?? ""}::${field.key}`, index] as const));
  const order = (r: T) => rank.get(`${r.stageKey ?? ""}::${r.fieldKey}`) ?? Number.MAX_SAFE_INTEGER;
  return [...readings].sort((a, b) => order(a) - order(b));
}

const UNWRITTEN_UNITS: ReadonlySet<string> = new Set(["device-display", "none"]);

export function unitLabel(unit: NativeUnit): string {
  return UNWRITTEN_UNITS.has(unit) ? "" : unit;
}

export function recordedUnitLabel(unit: string | null | undefined): string {
  if (!unit) return "";
  return UNWRITTEN_UNITS.has(unit) ? "" : unit;
}

export function observationSourceLabel(
  source: string | null | undefined,
): string {
  switch (source) {
    case "machine-displayed":
      return "from the machine display";
    case "device-computed":
      return "computed by the machine";
    case "practitioner-entered":
      return "entered by hand";
    case "estimated":
      return "estimated";
    case undefined:
    case null:
    default:
      return "";
  }
}

export type FieldDescriptor = {
  valueKind?: MachineField["valueKind"];
  choices?: string[];
  key: string;
  stageKey: string | null;
  expectedSource: MachineField["expectedSource"];
  label: string;
  unit: string;
  decimals: number;
  optional: boolean;
  editable: boolean;
  advisory: string[];
};

export type FieldGroup = {
  key: string;
  label: string;
  fields: FieldDescriptor[];
};

function describe(field: MachineField, stageKey: string | null, quiet = false): FieldDescriptor {
  const advisory: string[] = [];
  if (field.note && !quiet) advisory.push(field.note);
  if (field.verification === "pending-evidence" || field.verification === "unverified") {
    advisory.push(
      "This field's label, unit or precision is not yet confirmed against this exact model.",
    );
  }
  for (const r of field.ranges ?? []) {
    if (r.class === "hardware-enforced" && !r.discrepancy) continue;
    const span = [
      r.min !== undefined ? `min ${r.min}` : null,
      r.max !== undefined ? `max ${r.max}` : null,
    ]
      .filter(Boolean)
      .join(", ");
    advisory.push(
      r.discrepancy
        ? `Documented ${span}, but sources disagree (${r.discrepancy}). Record what the machine shows.`
        : `${r.class === "recommended-protocol" ? "Recommended" : "Published"} ${span}. Guidance only.`,
    );
  }
  return {
    ...(field.valueKind ? { valueKind: field.valueKind } : {}),
    ...(field.choices ? { choices: field.choices } : {}),
    key: field.key,
    stageKey,
    expectedSource: field.expectedSource,
    label: field.nativeLabel,
    unit: unitLabel(field.unit),
    decimals: field.decimals,
    optional: field.optional,
    editable: field.editable,
    advisory,
  };
}

export function nativeFieldGroups(
  profile: MachineProfile,
  mode: MachineMode,
): FieldGroup[] {
  const shown = (fields: readonly MachineField[], stageKey: string | null) =>
    fields
      .filter((f) => !isRetiredFromNewEntry(profile.profileId, mode.key, f.key))
      .map((f) => describe(f, stageKey, isQuietOnEntry(profile.profileId, mode.key, f.key)));
  const groups: FieldGroup[] = [];
  const modeFieldsShown = shown(mode.fields, null);
  if (modeFieldsShown.length > 0) {
    groups.push({
      key: "_mode",
      label: mode.nativeLabel,
      fields: modeFieldsShown,
    });
  }
  for (const stage of mode.stages) {
    groups.push({
      key: stage.key,
      label: stage.nativeLabel,
      fields: shown(stage.fields, stage.key),
    });
  }
  return groups;
}

export function blocksSubmission(outcome: ValidationOutcome): boolean {
  return outcome.ok === false;
}

export type SettingGroup = {
  groupId: string;
  channels: number[];
  readings: Record<string, ReadingValue>;
};

export function defaultSettingGroups(): SettingGroup[] {
  return [{ groupId: "g1", channels: [], readings: {} }];
}

export function addSettingGroup(groups: readonly SettingGroup[]): SettingGroup[] {
  return [
    ...groups,
    { groupId: `g${groups.length + 1}`, channels: [], readings: {} },
  ];
}

export type GroupIssue = { groupId: string; problem: string };

export function settingGroupIssues(
  profile: MachineProfile,
  groups: readonly SettingGroup[],
): GroupIssue[] {
  const out: GroupIssue[] = [];
  const seen = new Map<number, string>();
  for (const g of groups) {
    if (g.channels.length > 0 && !profile.channels) {
      out.push({
        groupId: g.groupId,
        problem: `${profile.model} has no independently controlled channels.`,
      });
      continue;
    }
    for (const c of g.channels) {
      if (profile.channels && (c < 1 || c > profile.channels.count)) {
        out.push({
          groupId: g.groupId,
          problem: `Channel ${c} is outside 1..${profile.channels.count}.`,
        });
      }
      const already = seen.get(c);
      if (already && already !== g.groupId) {
        out.push({
          groupId: g.groupId,
          problem: `Channel ${c} is already recorded in ${already}.`,
        });
      }
      seen.set(c, g.groupId);
    }
  }
  return out;
}

export type RecordedSetup = {
  profileId: string;
  profileVersion: number;
  modeKey: string;
  groups: SettingGroup[];
  recordedAt: string;
  sessionId: string;
};

export type PriorSetupRow = {
  key: string;
  label: string;
  unit: string;
  display: string;
};

export type PriorSetupView = {
  machine: string;
  profileId: string;
  profileVersion: number;
  modeLabel: string;
  groups: Array<{ groupId: string; channels: number[]; rows: PriorSetupRow[] }>;
  recordedAt: string;
  sessionId: string;
  renderedAgainstHistoricalVersion: boolean;
};

function displayValue(v: ReadingValue, decimals: number): string {
  if (v.kind === "absent") {
    return v.reason === "not-applicable"
      ? "—"
      : v.reason === "not-legible"
        ? "not legible"
        : "not recorded";
  }
  if (v.kind === "text") return v.value;
  const own = String(v.value).split(".")[1]?.length ?? 0;
  return v.value.toFixed(Math.max(decimals, own));
}

export function priorSetupView(
  setup: RecordedSetup,
  catalogue: readonly MachineProfile[] = MACHINE_CATALOGUE,
): PriorSetupView | { unavailable: string } {
  const profile = profileById(setup.profileId, catalogue);
  if (!profile) {
    return {
      unavailable: `This setup was recorded on profile '${setup.profileId}', which is no longer in the catalogue. The readings are preserved as recorded.`,
    };
  }

  const historical = setup.profileVersion !== profile.version;
  const recorded = profileAtVersion(setup.profileId, setup.profileVersion, catalogue);
  const mode = recorded ? findMode(recorded, setup.modeKey) : undefined;
  const byKey = new Map<string, MachineField>();
  if (mode) {
    for (const { field } of modeFields(mode)) byKey.set(field.key, field);
  }

  return {
    machine: machineModelLabel(profile),
    profileId: profile.profileId,
    profileVersion: setup.profileVersion,
    modeLabel: mode?.nativeLabel ?? setup.modeKey,
    recordedAt: setup.recordedAt,
    sessionId: setup.sessionId,
    renderedAgainstHistoricalVersion: historical,
    groups: setup.groups.map((g) => ({
      groupId: g.groupId,
      channels: [...g.channels],
      rows: Object.entries(g.readings).map(([key, value]) => {
        const field = byKey.get(key);
        return {
          key,
          label: field?.nativeLabel ?? key,
          unit: field ? unitLabel(field.unit) : "",
          display: displayValue(value, field?.decimals ?? 0),
        };
      }),
    })),
  };
}

export type SetupProposal =
  | { propose: true; groups: SettingGroup[]; needsReview: true }
  | { propose: false; reason: "profile" | "version" | "mode" | "unknown"; message: string };

export function proposeSetup(
  prior: RecordedSetup,
  target: { profileId: string; profileVersion: number; modeKey: string },
  catalogue: readonly MachineProfile[] = MACHINE_CATALOGUE,
): SetupProposal {
  const compat = carryForwardCompatibility(
    {
      profileId: prior.profileId,
      version: prior.profileVersion,
      modeKey: prior.modeKey,
    },
    {
      profileId: target.profileId,
      version: target.profileVersion,
      modeKey: target.modeKey,
    },
    catalogue,
  );
  if (!compat.carry) {
    return { propose: false, reason: compat.reason, message: compat.message };
  }
  return {
    propose: true,
    needsReview: true,
    groups: prior.groups.map((g) => ({
      groupId: g.groupId,
      channels: [...g.channels],
      readings: { ...g.readings },
    })),
  };
}
