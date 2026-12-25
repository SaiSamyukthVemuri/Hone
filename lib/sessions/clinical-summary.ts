import type { SessionBlock, SessionBlockArea } from "@/lib/types/database";
import { blockAreasLabel } from "@/lib/sessions/block-areas";
import { apilusModalityLabel } from "@/lib/constants";
import { toleranceLabel } from "@/lib/sessions/clinical-response";
import { unifiedReactionLabels } from "@/lib/sessions/reaction-unified";
import { orderByRecency } from "@/lib/sessions/charted-session";
import { machineSetupLine, type MachineSetupRead } from "@/lib/sessions/machine-setup-line";

export type ClinicalSummaryBlock = Pick<
  SessionBlock,
  | "sort_order"
  | "block_name"
  | "primary_area"
  | "side"
  | "custom_area_detail"
  | "mode"
  | "apilus_modality"
  | "energy_level"
  | "minutes_performed"
  | "probe_label"
  | "tolerance_rating"
  | "reaction_type"
  | "reaction_notes"
  | "caution_for_next_session"
  | "caution_note"
> & {
  id?: string;
  machine_frequency?: string | null;
  structured_areas?: ReadonlyArray<SessionBlockArea> | null;
  observation_chips_list?: ReadonlyArray<unknown>;
};

export type AreaSummary = {
  name: string;
  settingsLine: string | null;
  probeLine: string | null;
  toleranceLine: string | null;
  reactionLine: string | null;
  frequency: string | null;
  mode: string | null;
  technique: string | null;
  intensity: string | null;
  machineSetup?: MachineSetupRead;
};

export type LastSessionSummary = {
  areas: AreaSummary[];
  watchLines: string[];
  nextSessionNote: string | null;
};

const MODE_LABELS: Record<string, string> = {
  thermo: "Thermolysis",
  blend: "Blend",
  galv: "Galvanic",
};

function trimmedOrNull(value: string | null | undefined): string | null {
  const t = value?.trim();
  return t && t.length > 0 ? t : null;
}

export function machineFrequencyText(block: { machine_frequency?: string | null }): string | null {
  return trimmedOrNull(block.machine_frequency);
}

function areaName(block: ClinicalSummaryBlock, index: number): string {
  const label = blockAreasLabel(block.structured_areas, {
    primary_area: block.primary_area,
    side: block.side,
  });
  if (label) return label;
  const legacyName = trimmedOrNull(block.block_name);
  if (legacyName) return legacyName;
  return `Treatment area ${index + 1}`;
}

function settingsLine(block: ClinicalSummaryBlock): string | null {
  const parts: string[] = [];
  const frequency = machineFrequencyText(block);
  if (frequency) parts.push(frequency);
  if (block.mode && MODE_LABELS[block.mode]) parts.push(MODE_LABELS[block.mode]);
  if (block.apilus_modality) parts.push(apilusModalityLabel(block.apilus_modality));
  if (block.energy_level !== null && block.energy_level !== undefined) {
    parts.push(`EL ${block.energy_level}`);
  }
  if (block.minutes_performed !== null && block.minutes_performed !== undefined) {
    parts.push(`${block.minutes_performed} min`);
  }
  return parts.length > 0 ? parts.join(" - ") : null;
}

function reactionLine(block: ClinicalSummaryBlock): string | null {
  const labels = unifiedReactionLabels(
    block.reaction_type,
    block.observation_chips_list ?? [],
  );
  const note = trimmedOrNull(block.reaction_notes);
  if (labels.length === 0) {
    return note && note.length <= 140 ? note : null;
  }
  const label = labels.join(", ");
  if (note && note.length <= 140) return `${label}. ${note}`;
  return label;
}

export function buildLastSessionSummary(input: {
  blocks: readonly ClinicalSummaryBlock[];
  nextSessionNote: string | null;
  machineSetups?: ReadonlyMap<string, MachineSetupRead>;
}): LastSessionSummary {
  const machineSetupFor = (b: ClinicalSummaryBlock) =>
    b.id !== undefined ? input.machineSetups?.get(b.id) : undefined;
  const blocks = [...input.blocks].sort(
    (a, b) => a.sort_order - b.sort_order,
  );

  const areas: AreaSummary[] = blocks.map((b, i) => ({
    name: areaName(b, i),
    settingsLine: (() => {
      const setup = machineSetupFor(b);
      return setup ? machineSetupLine(setup, b.minutes_performed) : settingsLine(b);
    })(),
    probeLine: trimmedOrNull(b.probe_label),
    toleranceLine:
      typeof b.tolerance_rating === "number"
        ? `${b.tolerance_rating}/5 - ${toleranceLabel(b.tolerance_rating)}`
        : null,
    reactionLine: reactionLine(b),
    frequency: machineFrequencyText(b),
    mode: b.mode && MODE_LABELS[b.mode] ? MODE_LABELS[b.mode] : null,
    technique: b.apilus_modality ? apilusModalityLabel(b.apilus_modality) : null,
    intensity: b.energy_level !== null && b.energy_level !== undefined ? `EL ${b.energy_level}` : null,
    ...(machineSetupFor(b) ? { machineSetup: machineSetupFor(b) } : {}),
  }));

  const watchLines: string[] = [];
  blocks.forEach((b, i) => {
    const note = trimmedOrNull(b.caution_note);
    if (!b.caution_for_next_session && !note) return;
    const name = areaName(b, i);
    watchLines.push(note ? `${name}: ${note}` : `${name}: flagged to watch.`);
  });

  return {
    areas,
    watchLines,
    nextSessionNote: trimmedOrNull(input.nextSessionNote),
  };
}

export function pickNewestNonVoidSession<
  T extends { id: string; started_at: string; record_status: string | null },
>(sessions: ReadonlyArray<T>): T | undefined {
  return orderByRecency(sessions).find((session) => session.record_status !== "void");
}

export type LastTreatmentCandidate = {
  id: string;
  started_at: string;
  record_status: string | null;
  electrolysis_entries: ReadonlyArray<unknown>;
  laser_entries: ReadonlyArray<unknown>;
};

export function pickLastTreatment<T extends LastTreatmentCandidate>(
  sessions: ReadonlyArray<T>,
  blocksBySession: ReadonlyMap<string, ReadonlyArray<unknown>>,
): T | null {
  return (
    orderByRecency(sessions).find(
      (s) =>
        s.record_status !== "void" &&
        ((blocksBySession.get(s.id)?.length ?? 0) > 0 ||
          s.electrolysis_entries.length > 0 ||
          s.laser_entries.length > 0),
    ) ?? null
  );
}

export type WatchPlanCandidate = {
  id: string;
  started_at: string;
  record_status: string | null;
  next_session_note?: string | null;
};

export function pickPreClientWatchPlanSource<T extends WatchPlanCandidate>(
  sessions: ReadonlyArray<T>,
  blocksBySession: ReadonlyMap<
    string,
    ReadonlyArray<
      Pick<ClinicalSummaryBlock, "caution_for_next_session" | "caution_note">
    >
  >,
): T | null {
  return (
    orderByRecency(sessions).find((s) => {
      if (s.record_status === "void") return false;
      if (s.next_session_note?.trim()) return true;
      const blocks = blocksBySession.get(s.id) ?? [];
      return blocks.some(
        (b) =>
          b.caution_for_next_session === true || !!b.caution_note?.trim(),
      );
    }) ?? null
  );
}
