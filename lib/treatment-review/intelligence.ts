import { isChartedSessionCandidate } from "@/lib/sessions/charted-session";
import { formatAreaLabel, resolveBlockAreas } from "@/lib/sessions/block-areas";
import { unifiedReactionLabels } from "@/lib/sessions/reaction-unified";
import type { IntelligenceBlockInput, IntelligenceSessionInput } from "@/lib/sessions/treatment-intelligence";

type Block = Pick<IntelligenceBlockInput,
  "primary_area" | "structured_areas" | "side" | "probe_label" | "machine_frequency" |
  "energy_level" | "reaction_type" | "observation_chips_list" | "caution_note" | "caution_for_next_session"
> & { studio_machine_id: string | null; machine_mode_key: string | null };

type Visit = Pick<IntelligenceSessionInput, "id" | "started_at" | "record_status"> & {
  studio_id: string;
  client_id: string;
  deleted_at?: string | null;
  blocks: readonly Block[];
};

export type TreatmentHistory = {
  clientId: string;
  studioId: string;
  visits: readonly Visit[];
};

type Source = { sessionId: string; startedAt: string; href: string };
type Entry = { source: Source; time: number; block: Block | null };

function compareArea(area: string, entries: Map<string, Entry>) {
  const ordered = Array.from(entries.values()).sort((a, b) => b.time - a.time);
  const [latest, previous, third] = ordered;
  const tied = latest.time === previous?.time || (previous && previous.time === third?.time);
  const ambiguous = !latest.block || (previous && !previous.block);
  const warning = tied ? "Visits share a start time. Review the original charts."
    : ambiguous ? "Several areas or settings share a visit. Review the original charts."
    : null;
  const fields: { label: string; before: string | null; after: string | null; changed: boolean }[] = [];
  const current = latest.block;
  const prior = previous?.block;
  if (!warning && current) {
    function field(label: string, read: (block: Block) => string | null, comparable = true) {
      const before = prior ? read(prior)?.trim() || null : null;
      const after = current ? read(current)?.trim() || null : null;
      fields.push({ label, before, after, changed: comparable && !!before && !!after && before !== after });
    }
    const sameSetup = !!current.studio_machine_id && !!current.machine_mode_key &&
      current.studio_machine_id === prior?.studio_machine_id &&
      current.machine_mode_key === prior?.machine_mode_key &&
      !!current.machine_frequency && current.machine_frequency === prior.machine_frequency;
    field("Probe", b => b.probe_label);
    field("Frequency", b => b.machine_frequency);
    field("Energy level", b => Number.isFinite(b.energy_level) ? String(b.energy_level) : null, sameSetup);
    field("Reaction", b => unifiedReactionLabels(b.reaction_type, b.observation_chips_list ?? []).sort().join(", "));
    field("Caution flag", b => b.caution_for_next_session || b.caution_note?.trim() ? "Flagged" : "Not flagged");
    if (prior && !sameSetup) {
      return result("Machine details differ or are missing. Energy levels are not compared.");
    }
  }
  return result(warning);

  function result(message: string | null) {
    return { area, visits: entries.size, latest: latest.source, previous: previous ? previous.source : null,
      fields, warning: message };
  }
}

// Security: Only pass previously authorized chart history. No client record reads here.
export function compareTreatments({ studioId, clientId, visits }: TreatmentHistory) {
  if (!studioId.trim() || !clientId.trim()) throw new Error("Missing chart scope");
  const seen = new Set<string>();
  const areas = new Map<string, { label: string; entries: Map<string, Entry> }>();
  for (const visit of visits) {
    if (visit.studio_id !== studioId || visit.client_id !== clientId || !visit.id.trim() || seen.has(visit.id)) {
      throw new Error("Chart scope or identity mismatch");
    }
    seen.add(visit.id);
    if (!isChartedSessionCandidate(visit) || !visit.blocks.length) continue;
    const time = Date.parse(visit.started_at);
    if (!Number.isFinite(time)) throw new Error("Missing chart date");
    const source = {
      sessionId: visit.id, startedAt: visit.started_at,
      href: `/clients/${encodeURIComponent(clientId)}/sessions/${encodeURIComponent(visit.id)}`,
    };
    for (const block of visit.blocks) {
      const resolved = resolveBlockAreas(block.structured_areas, block);
      for (const area of resolved) {
        if (!area.area.trim()) continue;
        const key = area.laterality + "/" + area.area.trim().toLowerCase();
        const group = areas.get(key) ?? { label: formatAreaLabel(area), entries: new Map<string, Entry>() };
        const shared = resolved.length > 1 || group.entries.has(visit.id);
        group.entries.set(visit.id, { source, time, block: shared ? null : block });
        areas.set(key, group);
      }
    }
  }
  return Array.from(areas.values(), group => compareArea(group.label, group.entries))
    .sort((a, b) => Date.parse(b.latest.startedAt) - Date.parse(a.latest.startedAt) || a.area.localeCompare(b.area));
}

const chin: Block = {
  primary_area: "Chin", probe_label: "F3", machine_frequency: "27.12 MHz",
  studio_machine_id: "example-unit", machine_mode_key: "example-mode",
  energy_level: 4, reaction_type: "mild_redness", caution_for_next_session: false, caution_note: null,
};
const example = { studio_id: "example", client_id: "example-client", record_status: "draft" };
export const demoHistory: TreatmentHistory = {
  studioId: example.studio_id,
  clientId: example.client_id,
  visits: [
    { ...example, id: "first", started_at: "2026-11-04T16:00:00Z", blocks: [chin] },
    { ...example, id: "second", started_at: "2026-11-25T16:00:00Z", blocks: [
      chin, { ...chin, primary_area: "Upper lip", probe_label: "F2", reaction_type: null },
    ] },
    { ...example, id: "third", started_at: "2026-12-16T16:00:00Z",
      blocks: [{ ...chin, energy_level: 3, reaction_type: "none" }] },
  ],
};
