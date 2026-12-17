import { nativeFieldGroups } from "@/lib/machines/charting";
import type { MachineMode, MachineProfile } from "@/lib/machines/profile-contract";
import { assembleReadings } from "@/lib/machines/setting-groups";
import type { SettingGroupDraft } from "@/lib/machines/setting-groups";
import { validateReading } from "@/lib/machines/validate-reading";
import type { NoteCode } from "@/lib/machines/validate-reading";

export const RANGE_NOTE_CODES = [
  "outside_published_specification",
  "recommended_protocol_only",
  "documentation_discrepancy",
] as const satisfies readonly NoteCode[];
export type RangeNoteCode = (typeof RANGE_NOTE_CODES)[number];

export type RangeWarning = {
  groupId: string;
  stageKey: string | null;
  fieldKey: string;
  value: number;
  code: RangeNoteCode;
  message: string;
};

export function warningKey(w: RangeWarning): string {
  return [w.groupId, w.stageKey ?? "", w.fieldKey, String(w.value), w.code].join("::");
}

const isRangeCode = (c: NoteCode): c is RangeNoteCode =>
  (RANGE_NOTE_CODES as readonly NoteCode[]).includes(c);

export function rangeWarningsForDraft(
  profile: MachineProfile,
  mode: MachineMode,
  groups: readonly SettingGroupDraft[],
  installedOptions?: readonly string[],
): RangeWarning[] {
  const fieldGroups = nativeFieldGroups(profile, mode);
  const out: RangeWarning[] = [];
  for (const g of groups) {
    for (const r of assembleReadings(fieldGroups, g.values)) {
      if (r.value.kind !== "value") continue;
      const checked = validateReading(
        {
          profileId: profile.profileId,
          version: profile.version,
          modeKey: mode.key,
          stageKey: r.stageKey,
          fieldKey: r.fieldKey,
          value: r.value,
          source: r.observationSource,
          ...(g.channels.length > 0 ? { channel: g.channels[0] } : {}),
        },
        { catalogue: [profile], ...(installedOptions ? { installedOptions } : {}) },
      );
      if (!checked.ok) continue;
      for (const n of checked.notes) {
        if (!isRangeCode(n.code)) continue;
        out.push({
          groupId: g.id,
          stageKey: r.stageKey,
          fieldKey: r.fieldKey,
          value: r.value.value,
          code: n.code,
          message: n.message,
        });
      }
    }
  }
  return out;
}

export function unconfirmedWarnings(
  warnings: readonly RangeWarning[],
  confirmed: ReadonlySet<string>,
): RangeWarning[] {
  return warnings.filter((w) => !confirmed.has(warningKey(w)));
}

export function pruneConfirmations(
  confirmed: ReadonlySet<string>,
  warnings: readonly RangeWarning[],
): ReadonlySet<string> {
  const live = new Set(warnings.map(warningKey));
  const kept = [...confirmed].filter((k) => live.has(k));
  return kept.length === confirmed.size ? confirmed : new Set(kept);
}

export function rangeConfirmationBlocking(
  warnings: readonly RangeWarning[],
  confirmed: ReadonlySet<string>,
): string | null {
  const n = unconfirmedWarnings(warnings, confirmed).length;
  if (n === 0) return null;
  return n === 1
    ? "Confirm the value that is outside the documented range before saving."
    : `Confirm the ${n} values that are outside the documented range before saving.`;
}
