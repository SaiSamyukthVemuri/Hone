import {
  settingGroupIssues,
  type FieldDescriptor,
  type FieldGroup,
  type GroupIssue,
} from "./charting";
import type { MachineProfile, ReadingValue } from "./profile-contract";
import type { ReadingSubmission, RecordedReading } from "./machine-queries";
import { chronology, type ChronologyEntry } from "./capture-chronology";

// global setup and lost which probes used which values (Codex, 15cc6c99).
//     global control".

export function parse(raw: string, field?: Pick<FieldDescriptor, "valueKind">): ReadingValue | null {
  if (field?.valueKind === "text" || field?.valueKind === "choice") {
    return raw.trim() === "" ? null : { kind: "text", value: raw };
  }
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const n = Number(trimmed);
  if (!Number.isFinite(n)) return null;
  return { kind: "value", value: n };
}

export function draftKey(groupKey: string, f: FieldDescriptor): string {
  return `${groupKey}::${f.stageKey ?? ""}::${f.key}`;
}

export function assembleReadings(
  groups: readonly FieldGroup[],
  draft: Readonly<Record<string, string>>,
): ReadingSubmission[] {
  const readings: ReadingSubmission[] = [];
  for (const g of groups) {
    for (const f of g.fields) {
      const value = parse(draft[draftKey(g.key, f)] ?? "", f);
      if (value === null) continue;
      readings.push({
        stageKey: f.stageKey,
        fieldKey: f.key,
        value,
        observationSource: f.expectedSource,
      });
    }
  }
  return readings;
}

export type SettingGroupDraft = {
  id: string;
  recorded: boolean;
  channels: number[];
  values: Record<string, string>;
};

export function channelChoices(profile: MachineProfile): number[] {
  const count = profile.channels?.count ?? 0;
  if (count <= 0) return [];
  return Array.from({ length: count }, (_, i) => i + 1);
}

export function supportsDistinctGroups(profile: MachineProfile): boolean {
  return (
    channelChoices(profile).length > 0 &&
    profile.channels?.supportsDistinctSettingGroups === true
  );
}

export function addGroup(
  existing: readonly SettingGroupDraft[],
  ordinal: number,
): SettingGroupDraft[] {
  return [
    ...existing,
    { id: `g${ordinal}`, recorded: false, channels: [], values: {} },
  ];
}

export function firstGroup(): SettingGroupDraft[] {
  return [{ id: "g1", recorded: false, channels: [], values: {} }];
}

export type SettingGroupScope = {
  deviceId: string;
  profileId: string;
  profileVersion: number;
  modeKey: string;
};

export type RecordedGroupIdentity = SettingGroupScope & { groupKey: string };

export function copyCurrentSettingGroups(
  recorded: readonly RecordedReading[],
  scope: SettingGroupScope,
  fields: readonly FieldGroup[],
): SettingGroupDraft[] {
  const matching = recorded.filter((reading) =>
    reading.deviceId === scope.deviceId && reading.profileId === scope.profileId &&
    reading.profileVersion === scope.profileVersion && reading.modeKey === scope.modeKey,
  );
  const latest = new Map<string, ChronologyEntry>();
  for (const capture of chronology(matching)) latest.set(capture.groupKey, capture);

  return [...latest.values()]
    .sort((a, b) => (ordinalOf(a.groupKey) ?? 0) - (ordinalOf(b.groupKey) ?? 0) || a.groupKey.localeCompare(b.groupKey))
    .map((capture, index) => {
      const observed = new Map(capture.readings.map((reading) => [`${reading.stageKey ?? ""}::${reading.fieldKey}`, reading.value]));
      const values: Record<string, string> = {};
      for (const group of fields) {
        for (const field of group.fields) {
          const value = observed.get(`${field.stageKey ?? ""}::${field.key}`);
          if (value && value.kind !== "absent") values[draftKey(group.key, field)] = String(value.value);
        }
      }
      return { id: `g${index + 1}`, recorded: false, channels: [...capture.channels], values };
    })
    .filter((group) => Object.keys(group.values).length > 0);
}

export function groupsFromRecorded(
  recorded: readonly RecordedGroupIdentity[],
  scope: SettingGroupScope,
): SettingGroupDraft[] {
  const keys: string[] = [];
  for (const r of recorded) {
    if (
      r.deviceId !== scope.deviceId ||
      r.profileId !== scope.profileId ||
      r.profileVersion !== scope.profileVersion ||
      r.modeKey !== scope.modeKey
    ) {
      continue;
    }
    if (!keys.includes(r.groupKey)) keys.push(r.groupKey);
  }
  if (keys.length === 0) return firstGroup();
  return [...keys]
    .sort((a, b) => (ordinalOf(a) ?? 0) - (ordinalOf(b) ?? 0) || a.localeCompare(b))
    .map((id) => ({ id, recorded: true, channels: [], values: {} }));
}

function ordinalOf(groupKey: string): number | null {
  const m = /^g(\d+)$/.exec(groupKey);
  return m ? Number(m[1]) : null;
}

export function highestOrdinal(groups: readonly SettingGroupDraft[]): number {
  let n = 1;
  for (const g of groups) {
    const o = ordinalOf(g.id);
    if (o !== null && o > n) n = o;
  }
  return n;
}

export function recordedGroupsMoved(
  expected: readonly string[],
  current: readonly string[],
): boolean {
  const a = [...new Set(expected)].sort();
  const b = [...new Set(current)].sort();
  return a.length !== b.length || a.some((k, i) => k !== b[i]);
}

export function toggleChannel(
  group: SettingGroupDraft,
  channel: number,
  profile: MachineProfile,
): SettingGroupDraft {
  if (!channelChoices(profile).includes(channel)) return group;
  const has = group.channels.includes(channel);
  return {
    ...group,
    channels: has
      ? group.channels.filter((c) => c !== channel)
      : [...group.channels, channel].sort((a, b) => a - b),
  };
}

export function groupIssues(
  profile: MachineProfile,
  groups: readonly SettingGroupDraft[],
): GroupIssue[] {
  return settingGroupIssues(
    profile,
    groups.map((g) => ({ groupId: g.id, channels: g.channels, readings: {} })),
  );
}

export type GroupReadiness = "empty" | "partial" | "complete";

export function groupReadiness(
  fieldGroups: readonly FieldGroup[],
  group: SettingGroupDraft,
): GroupReadiness {
  const entered = fieldGroups.some((fg) =>
    fg.fields.some((f) => parse(group.values[draftKey(fg.key, f)] ?? "", f) !== null),
  );
  if (!entered) return "empty";
  const requiredComplete = fieldGroups.every((fg) =>
    fg.fields.every(
      (f) => f.optional || parse(group.values[draftKey(fg.key, f)] ?? "", f) !== null,
    ),
  );
  return requiredComplete ? "complete" : "partial";
}

export function draftBlocking(
  profile: MachineProfile,
  fieldGroups: readonly FieldGroup[],
  groups: readonly SettingGroupDraft[],
): string | null {
  const issues = settingGroupIssues(
    profile,
    groups.map((g) => ({ groupId: g.id, channels: g.channels, readings: {} })),
  );
  if (issues.length > 0) return issues[0]!.problem;

  const partial = groups.filter(
    (g) => groupReadiness(fieldGroups, g) === "partial",
  );
  if (partial.length === 0) return null;
  const numbers = partial.map(
    (g) => groups.findIndex((x) => x.id === g.id) + 1,
  );
  return `Setting group${partial.length > 1 ? "s" : ""} ${numbers.join(", ")} ${
    partial.length > 1 ? "are" : "is"
  } missing a required field.`;
}

export type GroupSubmission = {
  groupKey: string | null;
  newGroupRef: string | null;
  channels: number[];
  readings: ReadingSubmission[];
};

export function assembleGroupSubmissions(
  fieldGroups: readonly FieldGroup[],
  groups: readonly SettingGroupDraft[],
): GroupSubmission[] {
  const out: GroupSubmission[] = [];
  for (const g of groups) {
    const readings = assembleReadings(fieldGroups, g.values);
    if (readings.length === 0) continue;
    out.push({
      groupKey: g.recorded ? g.id : null,
      newGroupRef: g.recorded ? null : g.id,
      channels: g.channels,
      readings,
    });
  }
  return out;
}
