import { isMissingCommand } from "./save-attempt";

export const XCELL_PRO_PROFILE_ID = "dectro-apilus:xcell-pro";

export const STUDIO_MACHINE_MODELS = [
  { modelId: "dectro-apilus:xcell-pur", family: "Dectro", name: "Apilus xCell Pur", fields: "xcell", chartable: true },
  { modelId: XCELL_PRO_PROFILE_ID, family: "Dectro", name: "Apilus xCell Pro", fields: "xcell", chartable: false },
  { modelId: "dectro-apilus:senior-3g", family: "Dectro", name: "Apilus Senior 3G", fields: "dectro-apilus:senior-3g", chartable: true },
  { modelId: "dectro-apilus:junior-3g", family: "Dectro", name: "Apilus Junior 3G", fields: "dectro-apilus:junior-3g", chartable: true },
] as const;

export type StudioMachineModel = (typeof STUDIO_MACHINE_MODELS)[number];
export type StudioMachineModelId = StudioMachineModel["modelId"];

export function studioMachineChartable(model: StudioMachineModel, sandboxPro: boolean): boolean {
  return model.chartable || (sandboxPro && model.modelId === XCELL_PRO_PROFILE_ID);
}

export type StudioMachineSettings = { enabled: readonly StudioMachineModelId[]; defaultModel: StudioMachineModelId };

export type Rpc = (fn: string, args?: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message?: string; code?: string } | null }>;

export const isStudioMachineModel = (v: unknown): v is StudioMachineModelId => STUDIO_MACHINE_MODELS.some((m) => m.modelId === v);

type ChoiceRow = { studio_id: unknown; model_id: unknown; enabled: unknown; is_default: unknown };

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

export type StudioMachineSwitchesRead = { kind: "on"; settings: StudioMachineSettings } | { kind: "off" } | { kind: "failed" };

export async function readStudioMachineSwitches(studioId: string, rpc: Rpc): Promise<StudioMachineSwitchesRead> {
  try {
    const { data, error } = await rpc("get_studio_machine_choices");
    if (isMissingCommand(error)) return { kind: "off" };
    if (error || !Array.isArray(data)) return { kind: "failed" };
    if (!data.some((r) => !!r && typeof r === "object" && (r as ChoiceRow).studio_id === studioId)) return { kind: "off" };
    const settings = parseStudioMachineChoices(data, studioId);
    return settings ? { kind: "on", settings } : { kind: "failed" };
  } catch {
    return { kind: "failed" };
  }
}

export async function readStudioMachineSettings(studioId: string, rpc: Rpc): Promise<StudioMachineSettings | null> {
  const read = await readStudioMachineSwitches(studioId, rpc);
  return read.kind === "on" ? read.settings : null;
}

export type SettingsWrite = { ok: true } | { ok: false; error: string };

const GENERIC = "Your machine settings could not be saved. Nothing was changed.";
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

export function setStudioMachineModel(studioId: string, modelId: string, enabled: boolean, rpc: Rpc, sandboxPro = false): Promise<SettingsWrite> {
  const model = STUDIO_MACHINE_MODELS.find((m) => m.modelId === modelId);
  if (!model) return Promise.resolve({ ok: false, error: GENERIC });
  if (enabled && !studioMachineChartable(model, sandboxPro)) return Promise.resolve({ ok: false, error: REFUSAL.unpublished });
  return write(rpc, "set_studio_machine_model", { p_studio: studioId, p_model: modelId, p_enabled: enabled });
}

export function setStudioMachineDefault(studioId: string, modelId: string, rpc: Rpc, sandboxPro = false): Promise<SettingsWrite> {
  if (!isStudioMachineModel(modelId)) return Promise.resolve({ ok: false, error: GENERIC });
  if (modelId === XCELL_PRO_PROFILE_ID && !sandboxPro) return Promise.resolve({ ok: false, error: REFUSAL.unpublished });
  return write(rpc, "set_studio_machine_default", { p_studio: studioId, p_model: modelId });
}
