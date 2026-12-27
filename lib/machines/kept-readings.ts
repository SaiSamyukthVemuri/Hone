import type { FieldGroup } from "@/lib/machines/charting";
import { channelChoices, draftKey, type SettingGroupDraft } from "@/lib/machines/setting-groups";
import type { PendingSetupIdentity } from "@/lib/machines/pending-setup";
import type { RecordedReading } from "@/lib/machines/machine-queries";
import type { MachineProfile } from "@/lib/machines/profile-contract";

export type KeptReadings = {
  identity: PendingSetupIdentity;
  unit: string;
  mode: string;
  captures: string[];
  groups: SettingGroupDraft[];
  groupOrdinal: number;
  shown: Array<{ label: string; value: string }>;
};

export type ReadingsTarget = {
  identity: PendingSetupIdentity;
  unit: string;
  mode: string;
  captures: string[];
  recordedGroupKeys: string[];
  profile: MachineProfile;
  fieldGroups: readonly FieldGroup[];
};

export type KeptReadingsFit = "fits" | "choose" | "changed";

const isText = (v: unknown): v is string => typeof v === "string";
const isTexts = (v: unknown): v is string[] => Array.isArray(v) && v.every(isText);
const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

const captureOf = (r: Pick<RecordedReading, "captureId" | "groupKey" | "revision">) => `${r.captureId ?? ""}|${r.groupKey}|${r.revision}`;

export function recordedCaptures(recorded: readonly Pick<RecordedReading, "captureId" | "groupKey" | "revision">[]): string[] {
  return [...new Set(recorded.map(captureOf))].sort();
}

export function groupsHaveEntries(groups: readonly SettingGroupDraft[]): boolean {
  return groups.some((g) => g.channels.length > 0 || Object.values(g.values).some((v) => v.trim() !== ""));
}

export function keepReadings(target: ReadingsTarget, groups: SettingGroupDraft[], groupOrdinal: number): KeptReadings {
  const shown = groups.flatMap((g, i) => {
    const prefix = groups.length > 1 ? `Setting group ${i + 1}, ` : "";
    const channels = g.channels.length > 0 ? [{ label: `${prefix}${target.profile.channels?.nativeLabel ?? "Channel"}s`, value: g.channels.join(", ") }] : [];
    const values = target.fieldGroups.flatMap((fg) => fg.fields.map((f) => ({
      label: `${prefix}${fg.label === target.mode ? "" : `${fg.label}, `}${f.label}${f.unit ? ` (${f.unit})` : ""}`,
      value: g.values[draftKey(fg.key, f)] ?? "",
    })));
    return [...channels, ...values.filter((line) => line.value.trim() !== "")];
  });
  const { identity, unit, mode, captures } = target;
  return { identity, unit, mode, captures, groups, groupOrdinal, shown };
}

function parseGroup(v: unknown): SettingGroupDraft | null {
  if (!isRecord(v) || !isText(v.id) || typeof v.recorded !== "boolean") return null;
  if (!Array.isArray(v.channels) || !v.channels.every(isCount) || !isRecord(v.values)) return null;
  if (!Object.values(v.values).every(isText)) return null;
  return { id: v.id, recorded: v.recorded, channels: v.channels, values: v.values as Record<string, string> };
}

export function parseKeptReadings(v: unknown): KeptReadings | null {
  if (!isRecord(v) || !isRecord(v.identity)) return null;
  const { deviceId, profileId, profileVersion, modeKey } = v.identity;
  if (!isText(deviceId) || !isText(profileId) || !isCount(profileVersion) || !isText(modeKey)) return null;
  if (!isText(v.unit) || !isText(v.mode) || !isTexts(v.captures) || !isCount(v.groupOrdinal)) return null;
  if (!Array.isArray(v.groups) || v.groups.length === 0 || !Array.isArray(v.shown)) return null;
  const groups = v.groups.map(parseGroup);
  if (!groups.every((g) => g !== null) || new Set(groups.map((g) => g.id)).size !== groups.length) return null;
  if (!v.shown.every((l) => isRecord(l) && isText(l.label) && isText(l.value))) return null;
  return {
    identity: { deviceId, profileId, profileVersion, modeKey },
    unit: v.unit, mode: v.mode, captures: v.captures, groups, groupOrdinal: v.groupOrdinal,
    shown: v.shown as KeptReadings["shown"],
  };
}

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

export function keptReadingsFit(kept: KeptReadings, target: ReadingsTarget | null): KeptReadingsFit {
  if (!target || target.identity.deviceId !== kept.identity.deviceId || target.identity.modeKey !== kept.identity.modeKey) return "choose";
  if (target.identity.profileId !== kept.identity.profileId || target.identity.profileVersion !== kept.identity.profileVersion) return "changed";
  if (!same(target.captures, kept.captures)) return "changed";
  const fields = new Set(target.fieldGroups.flatMap((fg) => fg.fields.map((f) => draftKey(fg.key, f))));
  const channels = channelChoices(target.profile);
  const known = kept.groups.every((g) =>
    g.recorded === target.recordedGroupKeys.includes(g.id) &&
    g.channels.every((c) => channels.includes(c)) &&
    Object.keys(g.values).every((k) => fields.has(k)));
  return known ? "fits" : "changed";
}

const plain = (v: string): string => {
  const t = v.trim();
  return t !== "" && Number.isFinite(Number(t)) ? String(Number(t)) : t;
};

export function readingsReachedChart(kept: KeptReadings, recorded: readonly RecordedReading[]): boolean {
  const known = new Set(kept.captures);
  const added = new Map<string, { channels: number[]; values: string[] }>();
  for (const r of recorded) {
    const capture = captureOf(r);
    if (known.has(capture)) continue;
    const { deviceId, profileId, profileVersion, modeKey } = kept.identity;
    if (r.deviceId !== deviceId || r.profileId !== profileId || r.profileVersion !== profileVersion || r.modeKey !== modeKey) return false;
    const entry = added.get(capture) ?? { channels: r.channels, values: [] };
    if (r.value.kind !== "absent") entry.values.push(`${r.stageKey ?? ""}::${r.fieldKey}=${plain(String(r.value.value))}`);
    added.set(capture, entry);
  }
  const line = (channels: readonly number[], values: string[]) => `${[...channels].sort((a, b) => a - b).join(",")}#${values.sort().join("|")}`;
  const inChart = [...added.values()].map((c) => line(c.channels, c.values)).sort();
  const typed = kept.groups
    .filter((g) => groupsHaveEntries([g]))
    .map((g) => line(g.channels, Object.entries(g.values).filter(([, v]) => v.trim() !== "").map(([k, v]) => `${k.split("::").slice(1).join("::")}=${plain(v)}`)))
    .sort();
  return same(inChart, typed);
}
