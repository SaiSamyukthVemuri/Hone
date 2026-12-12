export type MachinesDraft = { enabled: readonly string[]; defaultModel: string };

export const PICK_ANOTHER_DEFAULT = "Pick another default first.";

export function toggleMachine(draft: MachinesDraft, modelId: string, on: boolean): { draft: MachinesDraft; refused: string | null } {
  if (!on && modelId === draft.defaultModel) return { draft, refused: PICK_ANOTHER_DEFAULT };
  const enabled = on
    ? draft.enabled.includes(modelId) ? draft.enabled : [...draft.enabled, modelId]
    : draft.enabled.filter((id) => id !== modelId);
  return { draft: { enabled, defaultModel: draft.defaultModel }, refused: null };
}

export function chooseDefault(draft: MachinesDraft, modelId: string): MachinesDraft {
  return draft.enabled.includes(modelId) ? { enabled: draft.enabled, defaultModel: modelId } : draft;
}

export function draftsEqual(a: MachinesDraft, b: MachinesDraft): boolean {
  if (a.defaultModel !== b.defaultModel) return false;
  const sa = new Set(a.enabled);
  const sb = new Set(b.enabled);
  return sa.size === sb.size && [...sa].every((id) => sb.has(id));
}

export type MachinesSaveStep = { kind: "model"; modelId: string; enabled: boolean } | { kind: "default"; modelId: string };

export function planMachinesSave(saved: MachinesDraft, draft: MachinesDraft): MachinesSaveStep[] {
  const steps: MachinesSaveStep[] = [];
  for (const id of draft.enabled) if (!saved.enabled.includes(id)) steps.push({ kind: "model", modelId: id, enabled: true });
  if (draft.defaultModel !== saved.defaultModel) steps.push({ kind: "default", modelId: draft.defaultModel });
  for (const id of saved.enabled) if (!draft.enabled.includes(id)) steps.push({ kind: "model", modelId: id, enabled: false });
  return steps;
}

export function machineAvailability(input: {
  chartable: boolean;
  gated: boolean;
  published: readonly string[] | null;
  modes: ReadonlyArray<{ key: string; label: string }>;
}): { lock: string | null; unavailableModes: string[] } {
  if (!input.chartable) return { lock: "Not published yet.", unavailableModes: [] };
  if (!input.gated) return { lock: null, unavailableModes: [] };
  if (input.published === null) return { lock: "Availability could not be checked. Reload the page.", unavailableModes: [] };
  const published = input.published;
  const missing = input.modes.filter((m) => !published.includes(m.key)).map((m) => m.label);
  if (missing.length === input.modes.length) return { lock: "Not published yet.", unavailableModes: [] };
  return { lock: null, unavailableModes: missing };
}
