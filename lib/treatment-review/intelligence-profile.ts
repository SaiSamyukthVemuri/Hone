import { compareTreatments, type TreatmentHistory } from "./intelligence";

type Visit = TreatmentHistory["visits"][number];
type Block = Visit["blocks"][number];
type ProfileBlock = Omit<Block, "machine_mode_key" | "studio_machine_id"> & {
  session_id: string;
  studio_machine_id?: string | null;
  machine_mode_key?: string | null;
  electrolysis_entries: readonly { deleted_at: string | null; observation_chips: unknown }[] | null;
};

export type Comparison = ReturnType<typeof compareTreatments>[number];

export function profileComparisons(
  studioId: string,
  clientId: string,
  sessions: readonly (Omit<Visit, "blocks"> & { modality: string; deleted_at: string | null })[],
  blocks: readonly ProfileBlock[],
  now: number,
): Comparison[] | null {
  const grouped = new Map<string, Block[]>();
  for (const b of blocks) {
    const list = grouped.get(b.session_id) ?? [];
    list.push({
      ...b,
      machine_mode_key: b.machine_mode_key ?? null,
      studio_machine_id: b.studio_machine_id ?? null,
      observation_chips_list: (b.electrolysis_entries ?? [])
        .filter(e => e.deleted_at === null)
        .map(e => e.observation_chips),
    });
    grouped.set(b.session_id, list);
  }
  const visits: Visit[] = [];
  for (const s of sessions) {
    if (s.modality !== "electrolysis" || s.deleted_at !== null || Date.parse(s.started_at) > now) continue;
    visits.push({ ...s, blocks: grouped.get(s.id) ?? [] });
  }
  try {
    return compareTreatments({ studioId, clientId, visits });
  } catch {
    return null;
  }
}

export function changedFacts(rows: readonly Comparison[]) {
  return rows.flatMap((row, areaIndex) =>
    row.fields.filter(f => f.changed).map(field => ({ areaIndex, field })),
  );
}

type Facts = ReturnType<typeof changedFacts>;

export function rankingInput(facts: Facts) {
  return facts.slice(0, 40).map(({ field, areaIndex }, id) => ({
    id, areaIndex, category: field.label,
    cautionAdded: field.label === "Caution flag" && field.after === "Flagged",
  }));
}

export function validateSelection(output: unknown, count: number): number[] | null {
  if (!output || typeof output !== "object" || !("ids" in output) || Object.keys(output).length !== 1) return null;
  const { ids } = output;
  if (!Array.isArray(ids) || !ids.length || ids.length > 3 || new Set(ids).size !== ids.length) return null;
  if (!ids.every(id => Number.isInteger(id) && id >= 0 && id < count)) return null;
  return ids;
}
