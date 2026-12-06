import { isMissingCommand } from "./save-attempt";

/**
 * THE OWNER'S MACHINE SWITCHES (0419).
 *
 * The shape is family -> model -> chart-field definition. Each model has its own switch and is saved as itself; two models may chart on the
 * same field definition (XCell Pur and XCell Pro both use the xCell fields). The studio has exactly one default, and the database keeps it an
 * enabled model: switching the default off is refused (`is_default`), so the owner moves the default first. Nothing ever re-picks a default.
 *
 * Reads go through `get_studio_machine_choices()` (the signed-in user's own studios, every model with its switch, nothing while the
 * `machine_switches` rollout is off for the studio). Writes go through the two owner commands, which re-check an active owner.
 */
export const STUDIO_MACHINE_MODELS = [
  { modelId: "dectro-apilus:xcell-pur", family: "Dectro", name: "Apilus XCell Pur", fields: "xcell", chartable: true },
  // Pro shares the xCell field definition, but nothing can chart it yet: there is no Pro profile, and the identity command does not accept it.
  { modelId: "dectro-apilus:xcell-pro", family: "Dectro", name: "Apilus XCell Pro", fields: "xcell", chartable: false },
  { modelId: "dectro-apilus:senior-3g", family: "Dectro", name: "Apilus Senior 3G", fields: "dectro-apilus:senior-3g", chartable: true },
  { modelId: "dectro-apilus:junior-3g", family: "Dectro", name: "Apilus Junior 3G", fields: "dectro-apilus:junior-3g", chartable: true },
] as const;

export type StudioMachineModel = (typeof STUDIO_MACHINE_MODELS)[number];
export type StudioMachineModelId = StudioMachineModel["modelId"];

/** `defaultModel` is always one of `enabled`: a read that breaks that is malformed and parses to null. */
export type StudioMachineSettings = { enabled: readonly StudioMachineModelId[]; defaultModel: StudioMachineModelId };

export type Rpc = (fn: string, args?: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message?: string; code?: string } | null }>;

export const isStudioMachineModel = (v: unknown): v is StudioMachineModelId => STUDIO_MACHINE_MODELS.some((m) => m.modelId === v);

type ChoiceRow = { studio_id: unknown; model_id: unknown; enabled: unknown; is_default: unknown };

/** The studio's switches from the choices rows. No rows for the studio (rollout off) or a malformed answer is null, never a guess. */
export function parseStudioMachineChoices(data: unknown, studioId: string): StudioMachineSettings | null {
  if (!Array.isArray(data) || !studioId) return null;
  const mine = data.filter((r): r is ChoiceRow => !!r && typeof r === "object" && (r as ChoiceRow).studio_id === studioId);
  if (mine.length === 0) return null;
  const enabled = STUDIO_MACHINE_MODELS.map((m) => m.modelId).filter((id) => mine.some((r) => r.model_id === id && r.enabled === true));
  const defaults = mine.filter((r) => r.is_default === true);
  if (defaults.length !== 1) return null;
  const def = defaults[0].model_id;
  if (!isStudioMachineModel(def) || !enabled.includes(def)) return null;
  return { enabled, defaultModel: def };
}

/** `off`: no rows for this studio, so the switches do not apply here (the rollout is off for it). `failed`: the read failed or was malformed. */
export type StudioMachineSwitchesRead = { kind: "on"; settings: StudioMachineSettings } | { kind: "off" } | { kind: "failed" };

export async function readStudioMachineSwitches(studioId: string, rpc: Rpc): Promise<StudioMachineSwitchesRead> {
  try {
    const { data, error } = await rpc("get_studio_machine_choices");
    // NOT APPLIED YET: before 0419 the command does not exist, so the switches do not apply anywhere. That is `off`, never `failed`: this
    // code can then deploy ahead of the migration and Settings > Machines shows exactly what it showed before.
    if (isMissingCommand(error)) return { kind: "off" };
    if (error || !Array.isArray(data)) return { kind: "failed" };
    if (!data.some((r) => !!r && typeof r === "object" && (r as ChoiceRow).studio_id === studioId)) return { kind: "off" };
    const settings = parseStudioMachineChoices(data, studioId);
    return settings ? { kind: "on", settings } : { kind: "failed" };
  } catch {
    return { kind: "failed" };
  }
}

/** The switches where they apply, else null: a new area's picker is then exactly what it was. */
export async function readStudioMachineSettings(studioId: string, rpc: Rpc): Promise<StudioMachineSettings | null> {
  const read = await readStudioMachineSwitches(studioId, rpc);
  return read.kind === "on" ? read.settings : null;
}

export type SettingsWrite = { ok: true } | { ok: false; error: string };

const GENERIC = "Your machine settings could not be saved. Nothing was changed.";
// The commands' own answers. Each one wrote nothing.
const REFUSAL: Record<string, string> = {
  is_default: "This is the default machine. Choose another default before turning it off.",
  unpublished: "This machine is not available yet. Nothing was changed.",
  not_enabled: "Turn this machine on before making it the default.",
};

async function write(rpc: Rpc, fn: string, args: Record<string, unknown>): Promise<SettingsWrite> {
  try {
    const { data, error } = await rpc(fn, args);
    if (error) return { ok: false, error: GENERIC };
    if (data === "changed" || data === "unchanged") return { ok: true };
    return { ok: false, error: typeof data === "string" && REFUSAL[data] ? REFUSAL[data] : GENERIC };
  } catch {
    return { ok: false, error: GENERIC };
  }
}

export function setStudioMachineModel(studioId: string, modelId: string, enabled: boolean, rpc: Rpc): Promise<SettingsWrite> {
  const model = STUDIO_MACHINE_MODELS.find((m) => m.modelId === modelId);
  if (!model) return Promise.resolve({ ok: false, error: GENERIC });
  if (enabled && !model.chartable) return Promise.resolve({ ok: false, error: REFUSAL.unpublished });
  return write(rpc, "set_studio_machine_model", { p_studio: studioId, p_model: modelId, p_enabled: enabled });
}

export function setStudioMachineDefault(studioId: string, modelId: string, rpc: Rpc): Promise<SettingsWrite> {
  if (!isStudioMachineModel(modelId)) return Promise.resolve({ ok: false, error: GENERIC });
  return write(rpc, "set_studio_machine_default", { p_studio: studioId, p_model: modelId });
}
