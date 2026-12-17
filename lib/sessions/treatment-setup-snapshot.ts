export type SessionMode = "thermo" | "galv" | "blend";

export const ENTRY_SETUP_FIELDS = [
  "thermolysis_intensity_percent",
  "thermolysis_duration_seconds",
  "galvanic_ma",
  "galvanic_duration_seconds",
  "units_of_lye",
  "pulse_count",
  "pulse_delay_seconds",
] as const;

export const BLOCK_SETUP_FIELDS = [
  "mode",
  "apilus_modality",
  "energy_level",
  "machine_frequency",
  "probe_key",
  "probe_brand",
  "probe_material",
  "probe_piece_type",
  "probe_shank",
  "probe_size_value",
  "probe_length",
  "probe_label",
  "probe_lot_number",
  "probe_inventory_item_id",
] as const;

export type SetupSourceBlock = {
  mode: string | null;
  apilus_modality: string | null;
  energy_level: number | null;
  machine_frequency: string | null;
  probe_key: string | null;
  probe_lot_number?: string | null;
  probe_inventory_item_id?: string | null;
};

export type SetupSourceEntry = {
  created_at: string;
  deleted_at: string | null;
  mode: string | null;
  thermolysis_intensity_percent: number | null;
  thermolysis_duration_seconds: number | null;
  galvanic_ma: number | null;
  galvanic_duration_seconds: number | null;
  units_of_lye: number | null;
  pulse_count: number | null;
  pulse_delay_seconds: number | null;
};

export type TreatmentSetupDraftPatch = {
  mode: string;
  apilusModality: string;
  energyLevel: string;
  probeKey: string;
  machineFrequency: string;
  thermolysisIntensityPercent: string;
  thermolysisDurationSeconds: string;
  galvanicMa: string;
  galvanicDurationSeconds: string;
  unitsOfLye: string;
  pulseCount: string;
  pulseDelay: string;
  probeLotNumber: string;
  probeInventoryItemId: string | null;
  probeLotConfirmed: false;
};

function s(n: number | null | undefined): string {
  return n != null ? String(n) : "";
}

export function firstLiveEntry<T extends SetupSourceEntry>(
  entries: readonly T[] | null | undefined,
): T | null {
  if (!entries || entries.length === 0) return null;
  const live = entries.filter((e) => e.deleted_at == null);
  if (live.length === 0) return null;
  return [...live].sort(
    (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime(),
  )[0];
}

export function buildTreatmentSetupDraftPatch(
  block: SetupSourceBlock,
  firstEntry: SetupSourceEntry | null,
  linkableInventoryItemIds?: ReadonlySet<string>,
): TreatmentSetupDraftPatch {
  const mode = ((block.mode ?? firstEntry?.mode) ?? "") as string;
  const isGalv = mode === "galv";
  const wantThermo = mode === "thermo" || mode === "blend";
  const wantGalv = mode === "galv" || mode === "blend";

  const pulseCount = firstEntry?.pulse_count ?? null;
  const pulseDelay =
    pulseCount != null && pulseCount <= 1 ? "" : s(firstEntry?.pulse_delay_seconds);

  return {
    mode,
    apilusModality: isGalv ? "" : (block.apilus_modality ?? ""),
    energyLevel: isGalv ? "" : s(block.energy_level),
    probeKey: block.probe_key ?? "",
    machineFrequency: block.machine_frequency ?? "",
    thermolysisIntensityPercent: wantThermo
      ? s(firstEntry?.thermolysis_intensity_percent)
      : "",
    thermolysisDurationSeconds: wantThermo
      ? s(firstEntry?.thermolysis_duration_seconds)
      : "",
    galvanicMa: wantGalv ? s(firstEntry?.galvanic_ma) : "",
    galvanicDurationSeconds: wantGalv ? s(firstEntry?.galvanic_duration_seconds) : "",
    unitsOfLye: wantGalv ? s(firstEntry?.units_of_lye) : "",
    pulseCount: s(pulseCount),
    pulseDelay,
    probeLotNumber: (block.probe_lot_number ?? "").trim(),
    probeInventoryItemId: resolveCopiedInventoryLink(
      block.probe_inventory_item_id ?? null,
      linkableInventoryItemIds,
    ),
    probeLotConfirmed: false,
  };
}

function resolveCopiedInventoryLink(
  sourceItemId: string | null,
  linkable: ReadonlySet<string> | undefined,
): string | null {
  if (!sourceItemId) return null;
  if (!linkable) return null;
  return linkable.has(sourceItemId) ? sourceItemId : null;
}
