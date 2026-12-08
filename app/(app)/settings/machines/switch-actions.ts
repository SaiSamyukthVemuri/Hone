"use server";

import { revalidatePath } from "next/cache";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { isStudioMachineModel, readStudioMachineSettings, setStudioMachineDefault, setStudioMachineModel } from "@/lib/machines/studio-machine-settings";
import { planMachinesSave } from "@/lib/machines/studio-machines-draft";
import { studioMachineRpc } from "@/lib/machines/studio-machine-rpc";
import type { StudioMachinesResult, StudioMachinesState } from "@/components/machines/studio-machines-form";

const NOT_OWNER = "Only studio owners can change machines.";
const NOT_SAVED = "Your machine settings could not be saved. Nothing was changed.";
const NOT_RELOADED = "Your machine settings were saved but could not be reloaded. Please refresh the page.";
const PARTLY_SAVED = "Only part of your changes could be saved. The switches now show what is saved.";

function parseDraft(input: unknown): StudioMachinesState | null {
  if (!input || typeof input !== "object") return null;
  const { enabled, defaultModel } = input as { enabled?: unknown; defaultModel?: unknown };
  if (!Array.isArray(enabled) || !enabled.every(isStudioMachineModel) || new Set(enabled).size !== enabled.length) return null;
  if (!isStudioMachineModel(defaultModel) || !enabled.includes(defaultModel)) return null;
  return { enabled: [...enabled], defaultModel };
}

export async function saveStudioMachinesAction(input: unknown): Promise<StudioMachinesResult> {
  const who = await requirePractitionerWithStudio();
  if (who.practitioner.role !== "owner") return { ok: false, error: NOT_OWNER };
  const draft = parseDraft(input);
  if (!draft) return { ok: false, error: NOT_SAVED };
  const studioId = who.studio.id;
  const current = await readStudioMachineSettings(studioId, studioMachineRpc);
  if (!current) return { ok: false, error: NOT_SAVED };
  const steps = planMachinesSave(current, draft);
  for (const [i, step] of steps.entries()) {
    const write = step.kind === "model"
      ? await setStudioMachineModel(studioId, step.modelId, step.enabled, studioMachineRpc)
      : await setStudioMachineDefault(studioId, step.modelId, studioMachineRpc);
    if (write.ok) continue;
    if (i === 0) return { ok: false, error: write.error };
    revalidatePath("/settings/machines");
    const fresh = await readStudioMachineSettings(studioId, studioMachineRpc);
    return fresh ? { ok: false, error: PARTLY_SAVED, state: { enabled: [...fresh.enabled], defaultModel: fresh.defaultModel } } : { ok: false, error: NOT_RELOADED };
  }
  if (steps.length === 0) return { ok: true, state: { enabled: [...current.enabled], defaultModel: current.defaultModel } };
  const fresh = await readStudioMachineSettings(studioId, studioMachineRpc);
  if (!fresh) return { ok: false, error: NOT_RELOADED };
  revalidatePath("/settings/machines");
  return { ok: true, state: { enabled: [...fresh.enabled], defaultModel: fresh.defaultModel } };
}
