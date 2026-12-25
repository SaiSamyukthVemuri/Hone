import {
  formatAreaLabel,
  resolveBlockAreas,
  type BlockArea,
} from "@/lib/sessions/block-areas";
import { apilusModalityLabel } from "@/lib/constants";
import { formatSeconds } from "@/lib/sessions/format-seconds";
import {
  READING_FIELD_LABELS,
  readingFieldOrder,
  type ReadingField,
} from "@/lib/sessions/reading-field-order";
import { numbingDisplay, toleranceLabel } from "@/lib/sessions/clinical-response";
import { unifiedReactionLabels } from "@/lib/sessions/reaction-unified";
import {
  firstLiveEntry,
  type SetupSourceEntry,
} from "@/lib/sessions/treatment-setup-snapshot";
import { machineFrequencyText, type ClinicalSummaryBlock } from "@/lib/sessions/clinical-summary";
import { compareChartedRecency } from "@/lib/sessions/charted-session";
import type { SessionBlockSide } from "@/lib/types/database";

const MODE_LABELS: Record<string, string> = {
  thermo: "Thermolysis",
  blend: "Blend",
  galv: "Galvanic",
};

function num(value: number | string | null | undefined): number | null {
  if (value == null) return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

function trimmedOrNull(value: string | null | undefined): string | null {
  const t = value?.trim();
  return t && t.length > 0 ? t : null;
}

export type PointOfCareEntry = {
  id?: string;
  created_at: string;
  deleted_at: string | null;
  mode: string | null;
  hairs_treated?: number | string | null;
  observation_chips?: unknown;
  comments?: string | null;
  thermolysis_intensity_percent?: number | string | null;
  thermolysis_duration_seconds?: number | string | null;
  galvanic_ma?: number | string | null;
  galvanic_duration_seconds?: number | string | null;
  units_of_lye?: number | string | null;
  pulse_count?: number | string | null;
  pulse_delay_seconds?: number | string | null;
};

export type PointOfCareBlock = {
  id: string;
  sort_order?: number | null;
  block_name?: string | null;
  primary_area?: string | null;
  side?: SessionBlockSide | string | null;
  mode?: string | null;
  apilus_modality?: string | null;
  energy_level?: number | string | null;
  minutes_performed?: number | string | null;
  machine_frequency?: string | null;
  probe_key?: string | null;
  probe_inventory_item_id?: string | null;
  studio_machine_id?: string | null;
  machine_profile_id?: string | null;
  machine_mode_key?: string | null;
  probe_label?: string | null;
  probe_type?: string | null;
  probe_size?: string | null;
  probe_lot_number?: string | null;
  probe_lot_confirmed?: boolean | null;
  numbing_status?: string | null;
  numbing_notes?: string | null;
  tolerance_rating?: number | null;
  reaction_type?: string | null;
  reaction_notes?: string | null;
  caution_for_next_session?: boolean | null;
  caution_note?: string | null;
  structured_areas?: ReadonlyArray<BlockArea> | null;
  entries?: ReadonlyArray<PointOfCareEntry> | null;
};

export type PointOfCareNote = {
  occurredAt: string;
  excerpt: string;
  truncated: boolean;
  authorName: string | null;
  total: number;
};

export type PointOfCareReading = {
  field: ReadingField;
  label: string;
  value: string;
};

export type PointOfCareArea = {
  key: string;
  areaLabel: string;
  minutes: number | null;
  frequency: string | null;
  probeLine: string | null;
  modeLabel: string | null;
  modalityLabel: string | null;
  energyLevel: number | null;
  readings: PointOfCareReading[];
  hairs: number | null;
  passCount: number;
  numbing: { label: string; note: string | null } | null;
  toleranceLine: string | null;
  responseLine: string | null;
  responseNote: string | null;
  cautionNote: string | null;
  cautionFlag: boolean;
  notes: string[];
};

export type PointOfCareMemory = {
  sessionId: string;
  startedAt: string;
  modality: string;
  areaHeadline: string | null;
  totalMinutes: number | null;
  totalHairs: number | null;
  areas: PointOfCareArea[];
  watchLines: string[];
  plan: string | null;
  consultationNote: PointOfCareNote | null;
  skinHairNote: PointOfCareNote | null;
  blocklessNote: string | null;
  supersededByEmptySession: boolean;
  careProvided?: string[];
};

const DEFAULT_EXCERPT_CHARS = 180;

export const BLOCKLESS_LASER_COPY =
  "This previous visit was charted as laser passes. Open the full chart to review what was recorded.";
export const BLOCKLESS_LEGACY_ENTRIES_COPY =
  "This previous visit contains legacy treatment entries without settings blocks. Open the full chart to review what was recorded.";

export function blocklessTreatmentCopy(input: {
  modality: string | null | undefined;
  hasLiveElectrolysisEntries: boolean;
}): string | null {
  if ((input.modality ?? "").trim().toLowerCase() === "laser") {
    return BLOCKLESS_LASER_COPY;
  }
  if (input.hasLiveElectrolysisEntries) return BLOCKLESS_LEGACY_ENTRIES_COPY;
  return null;
}

export function noteExcerpt(
  body: string | null | undefined,
  maxChars: number = DEFAULT_EXCERPT_CHARS,
): { excerpt: string; truncated: boolean } | null {
  const normalized = (body ?? "").replace(/\s+/g, " ").trim();
  if (normalized.length === 0) return null;
  if (normalized.length <= maxChars) {
    return { excerpt: normalized, truncated: false };
  }
  const hard = normalized.slice(0, maxChars);
  const lastSpace = hard.lastIndexOf(" ");
  const cut = lastSpace > maxChars * 0.6 ? hard.slice(0, lastSpace) : hard;
  return { excerpt: `${cut.trimEnd()}…`, truncated: true };
}

function probeLine(block: PointOfCareBlock): string | null {
  const lotNumber = trimmedOrNull(block.probe_lot_number);
  const lot = lotNumber
    ? `Lot #${lotNumber}${block.probe_lot_confirmed ? " (confirmed)" : ""}`
    : null;
  const label = trimmedOrNull(block.probe_label);
  if (label) return lot ? `${label} · ${lot}` : label;
  const legacy: string[] = [];
  const type = trimmedOrNull(block.probe_type);
  const size = trimmedOrNull(block.probe_size);
  if (type) legacy.push(type);
  if (size) legacy.push(size);
  if (lot) legacy.push(lot);
  return legacy.length > 0 ? legacy.join(" · ") : null;
}

function areaLabelFor(block: PointOfCareBlock, index: number): string {
  const areas = resolveBlockAreas(block.structured_areas, {
    primary_area: block.primary_area,
    side: block.side,
  });
  if (areas.length > 0) return areas.map(formatAreaLabel).join(" · ");
  const legacyName = trimmedOrNull(block.block_name);
  if (legacyName) return legacyName;
  return `Treatment area ${index + 1}`;
}

function resolveMode(
  block: PointOfCareBlock,
  canonical: PointOfCareEntry | null,
): string {
  return ((block.mode ?? canonical?.mode) ?? "").trim();
}

function buildReadings(
  block: PointOfCareBlock,
  canonical: PointOfCareEntry | null,
  mode: string,
): PointOfCareReading[] {
  const pulseCount = num(canonical?.pulse_count);
  const out: PointOfCareReading[] = [];

  const push = (field: ReadingField, value: string | null) => {
    if (value == null) return;
    out.push({ field, label: READING_FIELD_LABELS[field], value });
  };

  for (const field of readingFieldOrder(mode)) {
    switch (field) {
      case "energyLevel": {
        const v = num(block.energy_level);
        push(field, v != null ? `EL ${v}` : null);
        break;
      }
      case "unitsOfLye": {
        const v = num(canonical?.units_of_lye);
        push(field, v != null ? `${v} UL` : null);
        break;
      }
      case "galvanicDurationSeconds": {
        const v = num(canonical?.galvanic_duration_seconds);
        push(field, v != null ? `${v}s` : null);
        break;
      }
      case "galvanicMa": {
        const v = num(canonical?.galvanic_ma);
        push(field, v != null ? `${v} mA` : null);
        break;
      }
      case "thermolysisDurationSeconds": {
        push(field, formatSeconds(num(canonical?.thermolysis_duration_seconds)));
        break;
      }
      case "thermolysisIntensityPercent": {
        const v = num(canonical?.thermolysis_intensity_percent);
        push(field, v != null ? `${v}%` : null);
        break;
      }
      case "pulseCount": {
        push(
          field,
          pulseCount != null
            ? `${pulseCount} ${pulseCount === 1 ? "pulse" : "pulses"}`
            : null,
        );
        break;
      }
      case "pulseDelay": {
        const delay = num(canonical?.pulse_delay_seconds);
        push(
          field,
          pulseCount != null && pulseCount > 1 && delay != null
            ? `${delay.toFixed(2)}s delay`
            : null,
        );
        break;
      }
    }
  }
  return out;
}

export type RecordedPassSettings = {
  recordedAt: string;
  modeLabel: string | null;
  readings: PointOfCareReading[];
};

export function changedPassSettings(block: PointOfCareBlock): RecordedPassSettings[] {
  const live = (block.entries ?? []).filter(entry => entry.deleted_at == null);
  if (live.length < 2) return [];
  const ordered = live.sort((a, b) => compareChartedRecency(
    { started_at: b.created_at, id: b.id ?? "" }, { started_at: a.created_at, id: a.id ?? "" },
  ));
  const passes = ordered.map(entry => {
    const mode = resolveMode(block, entry);
    return {
      recordedAt: entry.created_at,
      modeLabel: MODE_LABELS[mode] ?? null,
      readings: buildReadings(block, entry, mode),
    };
  });
  const first = passes[0];
  const changed = passes.some(pass => pass.modeLabel !== first.modeLabel || pass.readings.length !== first.readings.length ||
    pass.readings.some((reading, index) => reading.field !== first.readings[index].field || reading.value !== first.readings[index].value));
  return changed ? passes : [];
}

function buildArea(block: PointOfCareBlock, index: number): PointOfCareArea {
  const allEntries = block.entries ?? [];
  const live = allEntries.filter((e) => e.deleted_at == null);
  const canonical = (firstLiveEntry(
    live as unknown as ReadonlyArray<SetupSourceEntry>,
  ) ?? null) as PointOfCareEntry | null;
  const mode = resolveMode(block, canonical);

  let hairs: number | null = null;
  for (const e of live) {
    const h = num(e.hairs_treated);
    if (h != null && h > 0) hairs = (hairs ?? 0) + h;
  }

  const responseLabels = unifiedReactionLabels(
    block.reaction_type,
    live.map((e) => e.observation_chips),
  );

  const notes: string[] = [];
  for (const e of [...live].sort((a, b) =>
    a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0,
  )) {
    const note = trimmedOrNull(e.comments);
    if (note) notes.push(note);
  }

  const tolerance = block.tolerance_rating;

  return {
    key: block.id,
    areaLabel: areaLabelFor(block, index),
    minutes: num(block.minutes_performed),
    frequency: machineFrequencyText(block),
    probeLine: probeLine(block),
    modeLabel: mode && MODE_LABELS[mode] ? MODE_LABELS[mode] : null,
    modalityLabel:
      mode !== "galv" && block.apilus_modality
        ? apilusModalityLabel(block.apilus_modality)
        : null,
    energyLevel: mode === "galv" ? null : num(block.energy_level),
    readings: buildReadings(block, canonical, mode),
    hairs,
    passCount: live.length,
    numbing: numbingDisplay(block.numbing_status, block.numbing_notes),
    toleranceLine:
      typeof tolerance === "number"
        ? `${tolerance}/5 - ${toleranceLabel(tolerance)}`
        : null,
    responseLine: responseLabels.length > 0 ? responseLabels.join(", ") : null,
    responseNote: trimmedOrNull(block.reaction_notes),
    cautionNote: trimmedOrNull(block.caution_note),
    cautionFlag: block.caution_for_next_session === true,
    notes,
  };
}

function areaHeadline(blocks: ReadonlyArray<PointOfCareBlock>): string | null {
  const seen = new Set<string>();
  const labels: string[] = [];
  for (const block of blocks) {
    const areas = resolveBlockAreas(block.structured_areas, {
      primary_area: block.primary_area,
      side: block.side,
    });
    for (const a of areas) {
      const key = `${a.area.trim().toLowerCase()}|${a.laterality}`;
      if (seen.has(key)) continue;
      seen.add(key);
      labels.push(formatAreaLabel(a));
    }
  }
  return labels.length > 0 ? labels.join(" · ") : null;
}

export type PointOfCareMemoryInput = {
  session: {
    id: string;
    started_at: string;
    modality: string;
    next_session_note?: string | null;
  };
  blocks: ReadonlyArray<PointOfCareBlock>;
  consultationNote?: {
    occurredAt: string;
    body: string | null;
    authorName?: string | null;
    total?: number;
  } | null;
  skinHairNote?: {
    occurredAt: string;
    body: string | null;
    authorName?: string | null;
    total?: number;
  } | null;
  planAlreadyShown?: string | null;
  supersededByEmptySession?: boolean;
  hasLiveElectrolysisEntries?: boolean;
  excerptChars?: number;
  careProvided?: ReadonlyArray<string> | null;
};

function toNote(
  input: {
    occurredAt: string;
    body: string | null;
    authorName?: string | null;
    total?: number;
  } | null
    | undefined,
  excerptChars: number,
): PointOfCareNote | null {
  if (!input) return null;
  const cut = noteExcerpt(input.body, excerptChars);
  if (!cut) return null;
  return {
    occurredAt: input.occurredAt,
    excerpt: cut.excerpt,
    truncated: cut.truncated,
    authorName: input.authorName ?? null,
    total: input.total ?? 1,
  };
}

export function toClinicalSummaryBlocks(
  blocks: ReadonlyArray<PointOfCareBlock>,
): ClinicalSummaryBlock[] {
  return blocks.map((b) => ({
    sort_order: b.sort_order ?? 0,
    block_name: b.block_name ?? null,
    primary_area: b.primary_area ?? null,
    side: (b.side ?? null) as ClinicalSummaryBlock["side"],
    custom_area_detail: null,
    mode: (b.mode ?? null) as ClinicalSummaryBlock["mode"],
    apilus_modality: (b.apilus_modality ??
      null) as ClinicalSummaryBlock["apilus_modality"],
    energy_level: num(b.energy_level),
    minutes_performed: num(b.minutes_performed),
    probe_label: b.probe_label ?? null,
    tolerance_rating: b.tolerance_rating ?? null,
    reaction_type: b.reaction_type ?? null,
    reaction_notes: b.reaction_notes ?? null,
    caution_for_next_session: b.caution_for_next_session === true,
    caution_note: b.caution_note ?? null,
    structured_areas: (b.structured_areas ??
      null) as ClinicalSummaryBlock["structured_areas"],
    observation_chips_list: (b.entries ?? [])
      .filter((e) => e.deleted_at == null)
      .map((e) => e.observation_chips),
  }));
}

export function buildPointOfCareMemory(
  input: PointOfCareMemoryInput,
): PointOfCareMemory {
  const excerptChars = input.excerptChars ?? DEFAULT_EXCERPT_CHARS;
  const ordered = [...input.blocks].sort(
    (a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0),
  );
  const areas = ordered.map((b, i) => buildArea(b, i));

  let totalMinutes: number | null = null;
  let totalHairs: number | null = null;
  for (const a of areas) {
    if (a.minutes != null && a.minutes > 0) {
      totalMinutes = (totalMinutes ?? 0) + a.minutes;
    }
    if (a.hairs != null && a.hairs > 0) totalHairs = (totalHairs ?? 0) + a.hairs;
  }

  const watchLines: string[] = [];
  ordered.forEach((block, i) => {
    const note = trimmedOrNull(block.caution_note);
    if (!block.caution_for_next_session && !note) return;
    const name = areas[i]?.areaLabel ?? areaLabelFor(block, i);
    watchLines.push(note ? `${name}: ${note}` : `${name}: flagged to watch.`);
  });

  const ownPlan = trimmedOrNull(input.session.next_session_note);
  const alreadyShown = trimmedOrNull(input.planAlreadyShown);
  const plan = ownPlan && ownPlan !== alreadyShown ? ownPlan : null;

  return {
    sessionId: input.session.id,
    startedAt: input.session.started_at,
    modality: input.session.modality,
    areaHeadline: areaHeadline(ordered),
    totalMinutes,
    totalHairs,
    areas,
    watchLines,
    plan,
    consultationNote: toNote(input.consultationNote, excerptChars),
    skinHairNote: toNote(input.skinHairNote, excerptChars),
    blocklessNote:
      areas.length === 0
        ? blocklessTreatmentCopy({
            modality: input.session.modality,
            hasLiveElectrolysisEntries:
              input.hasLiveElectrolysisEntries === true,
          })
        : null,
    supersededByEmptySession: input.supersededByEmptySession === true,
    ...(input.careProvided && input.careProvided.length > 0 ? { careProvided: [...input.careProvided] } : {}),
  };
}
