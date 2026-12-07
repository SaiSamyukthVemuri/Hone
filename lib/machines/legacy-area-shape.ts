import { resolveBlockAreas, type BlockArea } from "@/lib/sessions/block-areas";
import { findProbeOptionByKey, getProbeDisplayLabel } from "@/lib/probes";

type Num = number | string | null | undefined;
export type LegacyBlock = {
  mode?: string | null;
  apilus_modality?: string | null;
  energy_level?: Num;
  machine_frequency?: string | null;
  primary_area?: string | null;
  side?: string | null;
  custom_area_detail?: string | null;
  block_name?: string | null;
  block_notes?: string | null;
  probe_key?: string | null;
  probe_label?: string | null;
  probe_type?: string | null;
  probe_size?: string | null;
  probe_inventory_item_id?: string | null;
  probe_lot_number?: string | null;
  minutes_performed?: Num;
  probe_lot_confirmed?: boolean | null;
  tolerance_rating?: Num;
  reaction_type?: string | null;
  reaction_notes?: string | null;
  caution_for_next_session?: boolean | null;
  caution_note?: string | null;
  numbing_status?: string | null;
  numbing_notes?: string | null;
  structured_areas?: ReadonlyArray<BlockArea> | null;
};
export type LegacyPass = {
  id?: string;
  deleted_at?: string | null;
  hairs_treated?: Num;
  comments?: string | null;
  observation_chips?: string[] | null;
  thermolysis_intensity_percent?: Num;
  thermolysis_duration_seconds?: Num;
  galvanic_ma?: Num;
  galvanic_duration_seconds?: Num;
  units_of_lye?: Num;
  pulse_count?: Num;
  pulse_delay_seconds?: Num;
  intensity?: Num;
  duration_seconds?: Num;
  area?: string | null;
  areas?: ReadonlyArray<string> | null;
  mode?: string | null;
  apilus_modality?: string | null;
  energy_level?: Num;
  machine_frequency?: string | null;
  minutes_performed?: Num;
  probe_type?: string | null;
  probe_size?: string | null;
};
export type LegacyReadingRow = { label: string; value: string };
export type LegacyReadingGroup = { title: string; rows: LegacyReadingRow[] };

export const LEGACY_KEPT_TITLE = "Kept with the earlier area (not carried to the MultiPlex area)";
const MODE_LABEL: Record<string, string> = { thermo: "Thermolysis", blend: "Blend", galvanic: "Galvanic" };
const present = (v: unknown): boolean => v !== null && v !== undefined && String(v).trim() !== "";
const text = (v: unknown): string => String(v).trim();

export function legacyAreaSetupRows(block: LegacyBlock | null | undefined): LegacyReadingRow[] {
  const rows: LegacyReadingRow[] = [];
  if (present(block?.mode)) rows.push({ label: "Mode", value: MODE_LABEL[text(block?.mode)] ?? text(block?.mode) });
  const add = (label: string, v: unknown) => { if (present(v)) rows.push({ label, value: text(v) }); };
  add("Modality", block?.apilus_modality);
  add("Energy level", block?.energy_level);
  add("Frequency", block?.machine_frequency);
  return rows;
}
export function legacyPassRows(entry: LegacyPass | null | undefined, block?: LegacyBlock | null): LegacyReadingRow[] {
  const rows: LegacyReadingRow[] = [];
  const own = (label: string, v: unknown, blockV: unknown, map?: (x: string) => string) => {
    if (present(v) && (!present(blockV) || text(v) !== text(blockV))) rows.push({ label: `${label} (this pass)`, value: map ? map(text(v)) : text(v) });
  };
  own("Mode", entry?.mode, block?.mode, (x) => MODE_LABEL[x] ?? x);
  own("Modality", entry?.apilus_modality, block?.apilus_modality);
  own("Energy level", entry?.energy_level, block?.energy_level);
  own("Frequency", entry?.machine_frequency, block?.machine_frequency);
  own("Minutes", entry?.minutes_performed, undefined);
  own("Probe type", entry?.probe_type, block?.probe_type);
  own("Probe size", entry?.probe_size, block?.probe_size);
  const add = (label: string, v: unknown, unit = "") => { if (present(v)) rows.push({ label, value: `${text(v)}${unit}` }); };
  add("Thermolysis intensity", entry?.thermolysis_intensity_percent, "%");
  add("Thermolysis duration", entry?.thermolysis_duration_seconds, " s");
  add("Galvanic current", entry?.galvanic_ma, " mA");
  add("Galvanic duration", entry?.galvanic_duration_seconds, " s");
  add("Units of lye", entry?.units_of_lye);
  add("Intensity (earlier record)", entry?.intensity, "%");
  add("Duration (earlier record)", entry?.duration_seconds, " s");
  add("Pulse count", entry?.pulse_count);
  add("Pulse delay", entry?.pulse_delay_seconds, " s");
  return rows;
}
export function legacyReadingRows(block: LegacyBlock | null | undefined, entry: LegacyPass | null | undefined): LegacyReadingRow[] {
  const rows = [...legacyAreaSetupRows(block), ...legacyPassRows(entry)];
  return rows.length > 0 && !rows.some((r) => r.label === "Pulse count") && present(entry?.pulse_count) ? [...rows, { label: "Pulse count", value: text(entry?.pulse_count) }] : rows;
}

export type LegacyAreaShape = {
  areas: { area: string; laterality: string }[];
  probeKey: string | null;
  carryInventoryItemId: string | null;
  carried: { hairsTreated: number | null; comments: string | null; observationChips: string[] | null };
  livePasses: LegacyPass[];
  groups: LegacyReadingGroup[];
  passCount: number;
};

export function normalizeLegacyArea(block: LegacyBlock | null | undefined, entries: ReadonlyArray<LegacyPass> | null | undefined): LegacyAreaShape {
  const all = [...(entries ?? [])];
  const live = all.filter((e) => !e.deleted_at);
  const areas = resolveBlockAreas(block?.structured_areas ?? [], { primary_area: block?.primary_area, side: block?.side }).map((a) => ({ area: a.area, laterality: String(a.laterality) }));
  const probeKey = block?.probe_key && findProbeOptionByKey(block.probe_key) ? block.probe_key : null;
  const first = all[0];
  const hairs = first && present(first.hairs_treated) && Number.isFinite(Number(first.hairs_treated)) ? Number(first.hairs_treated) : null;

  const groups: LegacyReadingGroup[] = [];
  const setup = legacyAreaSetupRows(block);
  if (setup.length > 0) groups.push({ title: "This area", rows: setup });
  live.forEach((e, i) => {
    const rows = legacyPassRows(e, block);
    if (i > 0) {
      if (present(e.hairs_treated)) rows.push({ label: "Hairs treated", value: text(e.hairs_treated) });
      if (present(e.comments)) rows.push({ label: "Notes", value: text(e.comments) });
      if (e.observation_chips && e.observation_chips.length > 0) rows.push({ label: "Observations", value: e.observation_chips.join(", ") });
    }
    const own = e.areas && e.areas.length > 0 ? [...e.areas] : e.area ? [e.area] : [];
    if (own.length > 0 && [...own].sort().join(";") !== areas.map((a) => a.area).sort().join(";")) rows.push({ label: "Areas treated", value: own.join(" · ") });
    if (rows.length > 0) groups.push({ title: live.length > 1 ? `Pass ${i + 1} of ${live.length}` : "Pass", rows });
  });

  const kept: LegacyReadingRow[] = [];
  if (probeKey && (present(block?.probe_type) || present(block?.probe_size))) {
    kept.push({ label: "Probe type / size (typed in the earlier record)", value: [block?.probe_type, block?.probe_size].filter(present).map(text).join(" · ") });
  }
  if (!probeKey) {
    const legacyProbe = present(block?.probe_label) ? text(block?.probe_label) : [block?.probe_type, block?.probe_size].filter(present).map(text).join(" · ");
    if (legacyProbe) kept.push({ label: "Probe (typed in the earlier record)", value: legacyProbe });
  }
  if (!probeKey && present(block?.probe_inventory_item_id)) kept.push({ label: "Inventory link", value: "The lot number is carried; the link to the inventory item stays with the earlier area." });
  if (kept.length > 0) groups.push({ title: LEGACY_KEPT_TITLE, rows: kept });

  return {
    areas,
    probeKey,
    carryInventoryItemId: probeKey && present(block?.probe_inventory_item_id) ? text(block?.probe_inventory_item_id) : null,
    carried: { hairsTreated: hairs, comments: first?.comments ?? null, observationChips: first?.observation_chips ?? null },
    livePasses: live,
    groups,
    passCount: live.length,
  };
}
export const legacyReadingGroups = (block: LegacyBlock | null | undefined, entries: ReadonlyArray<LegacyPass> | null | undefined): LegacyReadingGroup[] => normalizeLegacyArea(block, entries).groups;
export const legacyPassCount = (entries: ReadonlyArray<{ deleted_at?: string | null }> | null | undefined): number => (entries ?? []).filter((e) => !e.deleted_at).length;

export const MULTIPLEX_CARRIED_TITLE = "Carried into the MultiPlex area";
export const MULTIPLEX_HISTORY_TITLE = "Kept in history with the earlier area";
export function buildLegacyCarry(block: LegacyBlock | null | undefined, entries: ReadonlyArray<LegacyPass> | null | undefined) {
  const shape = normalizeLegacyArea(block, entries);
  const num = (v: unknown): number | null => (present(v) && Number.isFinite(Number(v)) ? Number(v) : null);
  return {
    shape,
    payload: {
      minutesPerformed: num(block?.minutes_performed),
      probeOptionKey: shape.probeKey,
      probeLotNumber: block?.probe_lot_number ?? null,
      probeInventoryItemId: shape.carryInventoryItemId,
      probeLotConfirmed: Boolean(block?.probe_lot_confirmed),
      areas: shape.areas,
      readings: { hairsTreated: shape.carried.hairsTreated, comments: shape.carried.comments, observationChips: shape.carried.observationChips },
      toleranceRating: num(block?.tolerance_rating),
      reactionType: block?.reaction_type ?? null,
      reactionNotes: block?.reaction_notes ?? null,
      cautionForNextSession: Boolean(block?.caution_for_next_session),
      cautionNote: block?.caution_note ?? null,
      numbingStatus: block?.numbing_status ?? null,
      numbingNotes: block?.numbing_notes ?? null,
      customAreaDetail: block?.custom_area_detail ?? null,
      blockName: block?.block_name ?? null,
      blockNotes: block?.block_notes ?? null,
    },
  };
}
export function legacyCarriedRows(block: LegacyBlock | null | undefined, entries: ReadonlyArray<LegacyPass> | null | undefined): LegacyReadingRow[] {
  const { payload: p } = buildLegacyCarry(block, entries);
  const rows: LegacyReadingRow[] = [];
  if (present(p.blockName)) rows.push({ label: "Area name", value: text(p.blockName) });
  if (present(p.customAreaDetail)) rows.push({ label: "Area detail", value: text(p.customAreaDetail) });
  if (p.areas.length > 0) rows.push({ label: "Body areas", value: p.areas.map((a) => (a.laterality && a.laterality !== "n/a" ? `${a.area} (${a.laterality})` : a.area)).join(" · ") });
  const opt = p.probeOptionKey ? findProbeOptionByKey(p.probeOptionKey) : null;
  if (opt) rows.push({ label: "Probe", value: getProbeDisplayLabel(opt) });
  if (present(p.probeLotNumber)) rows.push({ label: "Lot", value: text(p.probeLotNumber) + (p.probeLotConfirmed ? " (confirmed)" : "") });
  if (p.probeInventoryItemId) rows.push({ label: "Inventory link", value: "Kept while the inventory lot still equals the lot recorded here; if it was edited since, the recorded lot is stored as typed and the link stays with the earlier area" });
  if (p.minutesPerformed !== null) rows.push({ label: "Minutes performed", value: String(p.minutesPerformed) });
  if (p.readings.hairsTreated !== null) rows.push({ label: "Hairs treated (first pass)", value: String(p.readings.hairsTreated) });
  if (present(p.readings.comments)) rows.push({ label: "Notes (first pass)", value: text(p.readings.comments) });
  if (p.readings.observationChips && p.readings.observationChips.length > 0) rows.push({ label: "Observations (first pass)", value: p.readings.observationChips.join(", ") });
  if (p.toleranceRating !== null) rows.push({ label: "Client tolerance", value: String(p.toleranceRating) });
  if (present(p.reactionType)) rows.push({ label: "Reaction", value: text(p.reactionType) });
  if (present(p.reactionNotes)) rows.push({ label: "Reaction notes", value: text(p.reactionNotes) });
  if (p.cautionForNextSession) rows.push({ label: "Caution for next session", value: present(p.cautionNote) ? text(p.cautionNote) : "Yes" });
  else if (present(p.cautionNote)) rows.push({ label: "Caution note", value: text(p.cautionNote) });
  if (present(p.numbingStatus)) rows.push({ label: "Numbing", value: text(p.numbingStatus) + (present(p.numbingNotes) ? ` · ${text(p.numbingNotes)}` : "") });
  if (present(p.blockNotes)) rows.push({ label: "Area notes", value: text(p.blockNotes) });
  return rows;
}

export function finishCarriedSplit(
  legacy: LegacyBlock | null | undefined,
  legacyEntries: ReadonlyArray<LegacyPass> | null | undefined,
  twin: LegacyBlock | null | undefined,
  twinEntries: ReadonlyArray<LegacyPass> | null | undefined,
): { carried: LegacyReadingRow[]; history: LegacyReadingRow[] } {
  const notLink = (r: LegacyReadingRow) => r.label !== "Inventory link";
  const carried = legacyCarriedRows(twin, twinEntries).filter(notLink);
  const held = new Set(carried.map((r) => `${r.label}\u0000${r.value}`));
  const history = legacyCarriedRows(legacy, legacyEntries).filter(notLink).filter((r) => !held.has(`${r.label}\u0000${r.value}`));
  return { carried, history };
}

export function areaSignature(block: { primary_area?: string | null; side?: string | null; structured_areas?: ReadonlyArray<{ area: string; laterality: string }> | null }): string {
  return resolveBlockAreas((block.structured_areas ?? []) as never, { primary_area: block.primary_area, side: block.side }).map((a) => `${a.area}|${a.laterality}`).sort().join(";");
}
export function carriedProbeKey(block: { probe_key?: string | null }): string | null {
  return block.probe_key && findProbeOptionByKey(block.probe_key) ? block.probe_key : null;
}
