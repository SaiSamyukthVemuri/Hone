import { MACHINE_CATALOGUE } from "@/lib/machines/catalogue";
import { isRetiredFromNewEntry } from "@/lib/machines/entry-policy";
import { currentProfile } from "@/lib/machines/profile-contract";
import { currentMachineReadings } from "@/lib/machines/recorded-summary";
import { copyPatchForMachine, legacySettingsEntered, type ReusedMachineSetup } from "@/lib/machines/pending-setup";
import type { RecordedReading } from "@/lib/machines/machine-queries";
import { blockAreaTitle, type TitledBlock } from "@/lib/sessions/area-title";
import { EMPTY_BLOCK_DRAFT, type BlockDraft } from "@/lib/sessions/block-draft";
import { recordedSettings, type RecordedSettingsBlock, type RecordedSettingsEntry } from "@/lib/sessions/recorded-settings";
import { buildTreatmentSetupDraftPatch, type SetupSourceBlock, type SetupSourceEntry } from "@/lib/sessions/treatment-setup-snapshot";

// Constraint: each field is decided here once. Areas and clinical answers stay, the lot is chosen again.
export const REUSE_RULE = {
  mode: "copy",
  apilusModality: "copy",
  energyLevel: "copy",
  machineFrequency: "copy",
  probeKey: "copy",
  thermolysisIntensityPercent: "copy",
  thermolysisDurationSeconds: "copy",
  galvanicMa: "copy",
  galvanicDurationSeconds: "copy",
  unitsOfLye: "copy",
  pulseCount: "copy",
  pulseDelay: "copy",
  primaryArea: "keep",
  side: "keep",
  customAreaDetail: "keep",
  areas: "keep",
  observationChips: "keep",
  reactionType: "keep",
  reactionNotes: "keep",
  cautionForNextSession: "keep",
  cautionNote: "keep",
  toleranceRating: "keep",
  numbingStatus: "keep",
  numbingNotes: "keep",
  comments: "keep",
  hairsTreated: "keep",
  minutes: "keep",
  probeLotNumber: "clear",
  probeInventoryItemId: "clear",
  probeLotConfirmed: "clear",
} as const satisfies Record<keyof BlockDraft, "copy" | "keep" | "clear">;

type CopiedField = { [K in keyof BlockDraft]: (typeof REUSE_RULE)[K] extends "copy" ? K : never }[keyof BlockDraft];
export type ReusedSettings = Pick<BlockDraft, CopiedField>;

const FIELDS = Object.keys(REUSE_RULE) as (keyof BlockDraft)[];
const COPIED = FIELDS.filter((f): f is CopiedField => REUSE_RULE[f] === "copy");

export function applyReusedSettings(draft: BlockDraft, from: ReusedSettings): BlockDraft {
  const cleared = Object.fromEntries(FIELDS.filter((f) => REUSE_RULE[f] === "clear").map((f) => [f, EMPTY_BLOCK_DRAFT[f]]));
  const copied = Object.fromEntries(COPIED.map((f) => [f, from[f]]));
  return { ...draft, ...cleared, ...copied };
}

export function blockSettingsEntered(draft: BlockDraft, studioFrequency?: string | null): boolean {
  const machineFrequency = draft.machineFrequency.trim() === (studioFrequency ?? "").trim() ? "" : draft.machineFrequency;
  return legacySettingsEntered({ ...draft, machineFrequency }) || draft.probeKey.trim() !== "" || draft.probeLotNumber.trim() !== "";
}

export type ReuseBlock = TitledBlock & RecordedSettingsBlock & {
  id: string;
  machine_frequency?: string | null;
  probe_key?: string | null;
  probe_label?: string | null;
};
export type ReuseEntry = RecordedSettingsEntry & { id?: string; created_at: string; deleted_at: string | null };
export type RecordedForReuse = { block: ReuseBlock; entries: ReuseEntry[] };

export function recordedForReuse(blocks: readonly (ReuseBlock & { entries?: readonly ReuseEntry[] | null; electrolysis_entries?: readonly ReuseEntry[] | null })[]): RecordedForReuse[] {
  return blocks.map((b) => ({
    block: {
      id: b.id, sort_order: b.sort_order, block_name: b.block_name, primary_area: b.primary_area, side: b.side, custom_area_detail: b.custom_area_detail, structured_areas: b.structured_areas,
      mode: b.mode, apilus_modality: b.apilus_modality, energy_level: b.energy_level, machine_frequency: b.machine_frequency,
      studio_machine_id: b.studio_machine_id, machine_profile_id: b.machine_profile_id, machine_mode_key: b.machine_mode_key,
      probe_key: b.probe_key, probe_label: b.probe_label,
    },
    entries: (b.entries ?? b.electrolysis_entries ?? []).map((e) => ({
      id: e.id, created_at: e.created_at, deleted_at: e.deleted_at, mode: e.mode, apilus_modality: e.apilus_modality, energy_level: e.energy_level,
      thermolysis_intensity_percent: e.thermolysis_intensity_percent, thermolysis_duration_seconds: e.thermolysis_duration_seconds,
      galvanic_ma: e.galvanic_ma, galvanic_duration_seconds: e.galvanic_duration_seconds, units_of_lye: e.units_of_lye,
      pulse_count: e.pulse_count, pulse_delay_seconds: e.pulse_delay_seconds, intensity: e.intensity, duration_seconds: e.duration_seconds,
    })),
  }));
}

export type NativeReadings = Readonly<Record<string, { readings: RecordedReading[]; unavailable: boolean }>>;

export type ReuseProfile = { profileId: string; version: number; modes: readonly { key: string }[] };

export type ReuseSource = {
  key: string;
  blockId: string;
  area: string;
  pass: number | null;
  modality: string | null;
  energyLevel: string | null;
  readings: string[];
  probe: string | null;
  kind: "none" | "legacy" | "native";
  settings: ReusedSettings;
  machine: ReusedMachineSetup;
  unavailable: boolean;
  machineMismatch?: boolean;
  hasExcludedReadings?: boolean;
};

function settingsOf(block: ReuseBlock, entry: ReuseEntry | null, kind: ReuseSource["kind"]): ReusedSettings {
  const ownMode = Boolean(entry?.mode && block.mode && entry.mode !== block.mode);
  const setup = ownMode ? { ...block, mode: entry!.mode, apilus_modality: entry!.apilus_modality ?? null, energy_level: entry!.energy_level ?? null } : block;
  const patch = copyPatchForMachine(kind, buildTreatmentSetupDraftPatch(setup as SetupSourceBlock, entry as SetupSourceEntry | null));
  return Object.fromEntries(COPIED.map((f) => [f, patch[f]])) as ReusedSettings;
}

// Constraint: history can span machines. Preview and entry must use the same profile version and groups.
function readingsForReuse(block: ReuseBlock, read: NativeReadings[string], catalogue: readonly ReuseProfile[]) {
  const profileId = block.machine_profile_id;
  if (!profileId) return null;
  if (!read.readings.length) return [];
  const profile = currentProfile(catalogue, profileId);
  const modeKey = block.machine_mode_key;
  if (!profile?.modes.some((mode) => mode.key === modeKey)) return null;
  const matching = read.readings.filter((r) =>
    r.blockId === block.id && r.deviceId === block.studio_machine_id &&
    r.profileId === profile.profileId && r.modeKey === modeKey,
  );
  if (!matching.length) return null;
  return matching.filter((r) => r.profileVersion === profile.version);
}

function previewReadings(readings: RecordedReading[]) {
  const retired = (r: RecordedReading) => isRetiredFromNewEntry(r.profileId, r.modeKey, r.fieldKey);
  if (!readings.some(retired)) return readings;
  // Constraint: removing a retired-only capture before choosing the latest group revives older settings.
  return currentMachineReadings(readings)?.readings.filter((r) => !retired(r)) ?? [];
}

export function reuseSources(
  recorded: readonly { block: ReuseBlock; entries: readonly ReuseEntry[] }[],
  nativeReadings: NativeReadings,
  unitNames: Readonly<Record<string, string>>,
  extraProfiles?: readonly ReuseProfile[],
): ReuseSource[] {
  const catalogue = extraProfiles ? [...MACHINE_CATALOGUE, ...extraProfiles] : MACHINE_CATALOGUE;
  return recorded.flatMap(({ block, entries }) => {
    const deviceId = block.studio_machine_id ?? null;
    const profileId = block.machine_profile_id ?? null;
    const kind = deviceId ? "native" as const : profileId ? "legacy" as const : "none" as const;
    const raw = deviceId ? nativeReadings[block.id] : undefined;
    const loaded = raw && !raw.unavailable;
    const readings = loaded ? readingsForReuse(block, raw, catalogue) : null;
    const preview = previewReadings(readings ?? []);
    const excluded = loaded && readings && preview.length < raw.readings.length;
    const unitName = deviceId ? (unitNames[deviceId] ?? null) : null;
    const machine: ReusedMachineSetup = {
      identity: deviceId || profileId ? { deviceId, profileId, modeKey: block.machine_mode_key ?? null } : null,
      readings: readings ?? [],
      ...(excluded && !preview.length ? { requiresEntry: true } : {}),
      unitName,
    };
    const live = entries.filter((e) => e.deleted_at == null).sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
    const passes: (ReuseEntry | null)[] = kind === "native" || live.length === 0 ? [null] : live;
    return passes.flatMap((entry, i) => {
      const settings = settingsOf(block, entry, kind);
      if (kind !== "native" && !blockSettingsEntered({ ...EMPTY_BLOCK_DRAFT, ...settings })) return [];
      const shown = recordedSettings(block, entry, kind === "native" ? { readings: preview, unitName } : null);
      return [{
        key: `${block.id}:${entry?.id ?? ""}`,
        blockId: block.id,
        area: blockAreaTitle(block).text,
        pass: passes.length > 1 ? i + 1 : null,
        modality: shown.modality ?? shown.mode,
        energyLevel: settings.mode === "galv" ? null : shown.energyLevel,
        readings: shown.readings,
        probe: block.probe_label ?? null,
        kind,
        settings,
        machine,
        unavailable: kind === "native" && !readings,
        ...(loaded && !readings ? { machineMismatch: true } : {}),
        ...(excluded ? { hasExcludedReadings: true } : {}),
      }];
    });
  });
}

// Constraint: a saved block stores its machine at once when chosen, so copying one into it would save.
export function sourcesForSavedBlock(sources: readonly ReuseSource[], block: { id: string; native: boolean }): ReuseSource[] {
  return block.native ? [] : sources.filter((s) => s.blockId !== block.id && s.kind !== "native");
}

export function reuseSourceName(source: Pick<ReuseSource, "area" | "pass">): string {
  return source.pass === null ? source.area : `${source.area}, pass ${source.pass}`;
}
