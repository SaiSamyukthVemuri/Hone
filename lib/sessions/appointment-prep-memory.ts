import {
  buildPointOfCareMemory,
  type PointOfCareArea,
  type PointOfCareBlock,
  changedPassSettings,
  type RecordedPassSettings,
} from "@/lib/sessions/point-of-care-memory";
import { formatAreaLabel, resolveBlockAreas } from "@/lib/sessions/block-areas";

export const NO_LAST_SESSION_NOTES_COPY =
  "No notes recorded at the last session.";

export const FLAGGED_TO_WATCH_COPY = "Flagged to watch.";

export type NarrativeSource =
  | "session_notes"
  | "next_session_note"
  | "caution_note"
  | "reaction_notes"
  | "numbing_notes"
  | "entry_comments"
  | "laser_observation_notes";

export const NARRATIVE_SOURCE_LABELS: Readonly<Record<NarrativeSource, string>> =
  {
    session_notes: "Legacy session notes",
    next_session_note: "For next visit",
    caution_note: "Watch",
    reaction_notes: "Response",
    numbing_notes: "Numbing",
    entry_comments: "Additional notes",
    laser_observation_notes: "Observation notes",
  };

export type NarrativeItem = {
  key: string;
  source: NarrativeSource;
  label: string;
  text: string;
};

export type AreaNarrativeItem = NarrativeItem & {
  areaKey: string;
  areaLabel: string;
};

export type AppointmentPrepNotes = {
  general: NarrativeItem[];
  forNextVisit: NarrativeItem | null;
  cautions: AreaNarrativeItem[];
  additional: AreaNarrativeItem[];
  responses: AreaNarrativeItem[];
  hasAny: boolean;
};

export type AppointmentPrepArea = {
  key: string;
  areaLabel: string;
  areaParts: string[];
  passCount: number;
  setup: Pick<
    PointOfCareArea,
    | "modeLabel"
    | "modalityLabel"
    | "frequency"
    | "probeLine"
    | "energyLevel"
    | "readings"
  >;
  outcome: Pick<
    PointOfCareArea,
    | "minutes"
    | "hairs"
    | "numbing"
    | "toleranceLine"
    | "responseLine"
    | "responseNote"
    | "cautionNote"
    | "cautionFlag"
    | "notes"
  >;
  setupRecorded: boolean;
  settingsChangedDuringSession: boolean;
  changedPasses: RecordedPassSettings[];
  outcomeRecorded: boolean;
};

export type AppointmentPrepMemory = {
  sessionId: string;
  startedAt: string;
  modality: string;
  areaHeadline: string | null;
  totalMinutes: number | null;
  totalHairs: number | null;
  areas: AppointmentPrepArea[];
  notes: AppointmentPrepNotes;
  blocklessNote: string | null;
  supersededByEmptySession: boolean;
};

export type PrepNarrativeItem = {
  sessionId: string;
  startedAt: string;
  text: string;
};

export type PrepFallbackItem = {
  key: string;
  source: Extract<NarrativeSource, "next_session_note" | "session_notes">;
  label: string;
  text: string;
  sessionId: string;
  startedAt: string;
};

export type NarrativeOwnership = "selected_treatment" | "external_visit";

export type NarrativeChronology =
  | "same"
  | "before_selected_treatment"
  | "after_selected_treatment";

export type PrepNarrativeRenderItem = {
  key: string;
  source: Extract<NarrativeSource, "next_session_note" | "session_notes">;
  label: string;
  text: string;
  sessionId: string;
  startedAt: string;
  ownership: NarrativeOwnership;
  chronology: NarrativeChronology;
};

export type PrepProvenanceModel = {
  owned: PrepNarrativeRenderItem[];
  external: PrepNarrativeRenderItem[];
};

function chronologyOf(
  itemStartedAt: string,
  selectedStartedAt: string | null,
): NarrativeChronology {
  if (selectedStartedAt == null) return "same";
  const a = new Date(itemStartedAt).getTime();
  const b = new Date(selectedStartedAt).getTime();
  if (!Number.isFinite(a) || !Number.isFinite(b) || a === b) return "same";
  return a > b ? "after_selected_treatment" : "before_selected_treatment";
}

export function buildPrepProvenanceModel(input: {
  selected: { sessionId: string; startedAt: string } | null;
  ownPlan?: string | null;
  ownLegacyNotes?: string | null;
  windowPlan?: PrepNarrativeItem | null;
  windowLegacyNotes?: PrepNarrativeItem | null;
}): PrepProvenanceModel {
  const selectedId = input.selected?.sessionId ?? null;
  const selectedAt = input.selected?.startedAt ?? null;
  const owned: PrepNarrativeRenderItem[] = [];
  const external: PrepNarrativeRenderItem[] = [];
  const seen = new Set<string>();

  const push = (
    source: PrepNarrativeRenderItem["source"],
    sessionId: string,
    startedAt: string,
    raw: string | null | undefined,
  ) => {
    const text = trimmedOrNull(raw);
    if (!text) return;
    const identity = JSON.stringify([source, sessionId, text]);
    if (seen.has(identity)) return;
    seen.add(identity);
    const ownership: NarrativeOwnership =
      selectedId != null && sessionId === selectedId
        ? "selected_treatment"
        : "external_visit";
    const item: PrepNarrativeRenderItem = {
      key: `${source}:${sessionId}`,
      source,
      label: NARRATIVE_SOURCE_LABELS[source],
      text,
      sessionId,
      startedAt,
      ownership,
      chronology:
        ownership === "selected_treatment"
          ? "same"
          : chronologyOf(startedAt, selectedAt),
    };
    (ownership === "selected_treatment" ? owned : external).push(item);
  };

  if (input.selected) {
    push("next_session_note", input.selected.sessionId, input.selected.startedAt, input.ownPlan);
    push("session_notes", input.selected.sessionId, input.selected.startedAt, input.ownLegacyNotes);
  }

  const wp = input.windowPlan;
  if (wp) push("next_session_note", wp.sessionId, wp.startedAt, wp.text);
  const wl = input.windowLegacyNotes;
  if (wl) push("session_notes", wl.sessionId, wl.startedAt, wl.text);

  const collapse = (list: PrepNarrativeRenderItem[]) => {
    const plans = new Map<string, string>();
    for (const i of list) {
      if (i.source === "next_session_note") plans.set(i.sessionId, i.text);
    }
    return list.filter(
      (i) => !(i.source === "session_notes" && plans.get(i.sessionId) === i.text),
    );
  };

  return { owned: collapse(owned), external: collapse(external) };
}

export type PrepLaserEntry = {
  id?: string;
  deleted_at?: string | null;
  zone?: string | null;
  observation_notes?: string | null;
};

export type PrepOrphanEntry = {
  id?: string;
  deleted_at?: string | null;
  block_id?: string | null;
  area?: string | null;
  comments?: string | null;
  created_at?: string | null;
};

export type AppointmentPrepMemoryInput = {
  session: {
    id: string;
    started_at: string;
    modality: string;
    session_notes?: string | null;
    next_session_note?: string | null;
  };
  blocks: ReadonlyArray<PointOfCareBlock>;
  laserEntries?: ReadonlyArray<PrepLaserEntry> | null;
  electrolysisEntries?: ReadonlyArray<PrepOrphanEntry> | null;
  supersededByEmptySession?: boolean;
  hasLiveElectrolysisEntries?: boolean;
};

function trimmedOrNull(value: string | null | undefined): string | null {
  const t = value?.trim();
  return t && t.length > 0 ? t : null;
}

function noteIdentity(
  source: NarrativeSource,
  areaKey: string,
  text: string,
): string {
  return JSON.stringify([source, areaKey, text]);
}

class NarrativeCollector {
  private seen = new Set<string>();
  private counter = 0;

  add(
    source: NarrativeSource,
    areaKey: string,
    areaLabel: string,
    raw: string | null | undefined,
  ): AreaNarrativeItem | null {
    const text = trimmedOrNull(raw);
    if (!text) return null;
    const identity = noteIdentity(source, areaKey, text);
    if (this.seen.has(identity)) return null;
    this.seen.add(identity);
    this.counter += 1;
    return {
      key: `${source}:${areaKey}:${this.counter}`,
      source,
      label: NARRATIVE_SOURCE_LABELS[source],
      text,
      areaKey,
      areaLabel,
    };
  }
}

export function buildLastSessionNoteSections(input: {
  session: { session_notes?: string | null; next_session_note?: string | null };
  areas: ReadonlyArray<AppointmentPrepArea>;
  laserEntries?: ReadonlyArray<PrepLaserEntry> | null;
  electrolysisEntries?: ReadonlyArray<PrepOrphanEntry> | null;
  sessionId?: string | null;
}): AppointmentPrepNotes {
  const collect = new NarrativeCollector();
  const SESSION_KEY = "session";

  const planText = trimmedOrNull(input.session.next_session_note);
  const forNextVisit = collect.add(
    "next_session_note",
    SESSION_KEY,
    "",
    planText,
  );
  const general: NarrativeItem[] = [];
  const sessionNotes = trimmedOrNull(input.session.session_notes);
  if (sessionNotes && sessionNotes !== planText) {
    const item = collect.add(
      "session_notes",
      SESSION_KEY,
      "",
      sessionNotes,
    );
    if (item) general.push(item);
  }

  const cautions: AreaNarrativeItem[] = [];
  const responses: AreaNarrativeItem[] = [];
  const additional: AreaNarrativeItem[] = [];

  for (const area of input.areas) {
    const caution = collect.add(
      "caution_note",
      area.key,
      area.areaLabel,
      area.outcome.cautionNote
        ?? (area.outcome.cautionFlag ? FLAGGED_TO_WATCH_COPY : null),
    );
    if (caution) cautions.push(caution);

    const response = collect.add(
      "reaction_notes",
      area.key,
      area.areaLabel,
      area.outcome.responseNote,
    );
    if (response) responses.push(response);

    const numbing = collect.add(
      "numbing_notes",
      area.key,
      area.areaLabel,
      area.outcome.numbing?.note ?? null,
    );
    if (numbing) additional.push(numbing);

    for (const note of area.outcome.notes) {
      const item = collect.add(
        "entry_comments",
        area.key,
        area.areaLabel,
        note,
      );
      if (item) additional.push(item);
    }
  }

  const renderedBlockIds = new Set(input.areas.map((a) => a.key));
  const orphans = [...(input.electrolysisEntries ?? [])]
    .filter(
      (e) =>
        e.deleted_at == null
        && (!e.block_id || !renderedBlockIds.has(e.block_id)),
    )
    .sort((a, b) => {
      const ac = a.created_at ?? "";
      const bc = b.created_at ?? "";
      return ac < bc ? -1 : ac > bc ? 1 : 0;
    });
  for (const entry of orphans) {
    const area = trimmedOrNull(entry.area);
    const item = collect.add(
      "entry_comments",
      area ? `entry:${area.toLowerCase()}` : "entry:unassigned",
      area ?? "Recorded without a treatment area",
      entry.comments,
    );
    if (item) additional.push(item);
  }

  for (const entry of input.laserEntries ?? []) {
    if (entry.deleted_at != null) continue;
    const zone = trimmedOrNull(entry.zone) ?? "Laser";
    const item = collect.add(
      "laser_observation_notes",
      `laser:${zone.toLowerCase()}`,
      zone,
      entry.observation_notes,
    );
    if (item) additional.push(item);
  }

  return {
    general,
    forNextVisit,
    cautions,
    additional,
    responses,
    hasAny:
      general.length > 0
      || forNextVisit != null
      || cautions.length > 0
      || additional.length > 0
      || responses.length > 0,
  };
}

function toPrepArea(area: PointOfCareArea, block?: PointOfCareBlock): AppointmentPrepArea {
  const passes = block ? changedPassSettings(block) : [];
  const passCountOf = area.passCount;
  const setup = {
    modeLabel: area.modeLabel,
    modalityLabel: area.modalityLabel,
    frequency: area.frequency,
    probeLine: area.probeLine,
    energyLevel: area.energyLevel,
    readings: area.readings,
  };
  const outcome = {
    minutes: area.minutes,
    hairs: area.hairs,
    numbing: area.numbing,
    toleranceLine: area.toleranceLine,
    responseLine: area.responseLine,
    responseNote: area.responseNote,
    cautionNote: area.cautionNote,
    cautionFlag: area.cautionFlag,
    notes: area.notes,
  };
  return {
    key: area.key,
    areaLabel: area.areaLabel,
    areaParts: block ? areaPartsFor(block) : [area.areaLabel],
    passCount: area.passCount,
    setup,
    outcome,
    setupRecorded:
      setup.modeLabel != null
      || setup.modalityLabel != null
      || setup.frequency != null
      || setup.probeLine != null
      || setup.energyLevel != null
      || setup.readings.length > 0,
    settingsChangedDuringSession: passes.length > 0,
    changedPasses: passes,
    outcomeRecorded:
      outcome.minutes != null
      || outcome.hairs != null
      || outcome.numbing != null
      || outcome.toleranceLine != null
      || outcome.responseLine != null
      || outcome.responseNote != null
      || outcome.cautionNote != null
      || outcome.cautionFlag
      || outcome.notes.length > 0
      || passCountOf > 0,
  };
}

export function buildAppointmentPrepMemory(
  input: AppointmentPrepMemoryInput,
): AppointmentPrepMemory {
  const memory = buildPointOfCareMemory({
    session: {
      id: input.session.id,
      started_at: input.session.started_at,
      modality: input.session.modality,
      next_session_note: input.session.next_session_note ?? null,
    },
    blocks: input.blocks,
    supersededByEmptySession: input.supersededByEmptySession,
    hasLiveElectrolysisEntries: input.hasLiveElectrolysisEntries,
  });

  const blocksById = new Map(input.blocks.map(block => [block.id, block]));
  const areas = memory.areas.map(area => toPrepArea(area, blocksById.get(area.key)));

  return {
    sessionId: memory.sessionId,
    startedAt: memory.startedAt,
    modality: memory.modality,
    areaHeadline: memory.areaHeadline,
    totalMinutes: memory.totalMinutes,
    totalHairs: memory.totalHairs,
    areas,
    notes: buildLastSessionNoteSections({
      session: input.session,
      areas,
      laserEntries: input.laserEntries,
      electrolysisEntries: input.electrolysisEntries,
      sessionId: memory.sessionId,
    }),
    blocklessNote: memory.blocklessNote,
    supersededByEmptySession: memory.supersededByEmptySession,
  };
}

function areaPartsFor(block: PointOfCareBlock): string[] {
  const areas = resolveBlockAreas(block.structured_areas, {
    primary_area: block.primary_area,
    side: block.side,
  });
  if (areas.length > 0) return areas.map(formatAreaLabel);
  const legacyName = trimmedOrNull(block.block_name);
  return legacyName ? [legacyName] : [];
}

export function prepMemoryInputFromTreatment(selected: {
  session: {
    id: string;
    started_at: string;
    modality: string;
    session_notes?: string | null;
    next_session_note?: string | null;
    laser_entries?: ReadonlyArray<PrepLaserEntry> | null;
    electrolysis_entries?: ReadonlyArray<PrepOrphanEntry> | null;
  };
  blocks: ReadonlyArray<PointOfCareBlock>;
  supersededByEmptySession: boolean;
}): AppointmentPrepMemoryInput {
  return {
    session: {
      id: selected.session.id,
      started_at: selected.session.started_at,
      modality: selected.session.modality,
      session_notes: selected.session.session_notes ?? null,
      next_session_note: selected.session.next_session_note ?? null,
    },
    blocks: selected.blocks,
    laserEntries: selected.session.laser_entries ?? null,
    electrolysisEntries: selected.session.electrolysis_entries ?? null,
    supersededByEmptySession: selected.supersededByEmptySession,
    hasLiveElectrolysisEntries: (
      selected.session.electrolysis_entries ?? []
    ).some((e) => e.deleted_at == null),
  };
}
