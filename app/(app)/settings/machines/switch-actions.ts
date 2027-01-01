"use server";

import { revalidatePath } from "next/cache";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { STUDIO_MACHINE_MODELS, isStudioMachineModel, readStudioMachineSettings, setStudioMachineDefault, setStudioMachineModel } from "@/lib/machines/studio-machine-settings";
import { planMachinesSave, type MachinesSaveStep } from "@/lib/machines/studio-machines-draft";
import { studioMachineRpc } from "@/lib/machines/studio-machine-rpc";
import { sandboxXcellProEnabled } from "@/lib/machines/synthetic-profile";
import type { StudioMachinesResult, StudioMachinesState } from "@/components/machines/studio-machines-form";

const NOT_OWNER = "Only studio owners can change machines.";
const NOT_SAVED = "Your machine settings could not be saved. Nothing was changed.";
const NOT_RELOADED = "Your machine settings were saved but could not be reloaded. Please refresh the page.";

function stepNotSaved(step: MachinesSaveStep): string {
  const name = STUDIO_MACHINE_MODELS.find((m) => m.modelId === step.modelId)?.name ?? "this machine";
  if (step.kind === "default") return `Making ${name} the default did not save.`;
  return `Switching ${name} ${step.enabled ? "on" : "off"} did not save.`;
}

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
  const sandboxPro = sandboxXcellProEnabled(studioId);
  const current = await readStudioMachineSettings(studioId, studioMachineRpc);
  if (!current) return { ok: false, error: NOT_SAVED };
  const steps = planMachinesSave(current, draft);
  for (const [i, step] of steps.entries()) {
    const write = step.kind === "model"
      ? await setStudioMachineModel(studioId, step.modelId, step.enabled, studioMachineRpc, sandboxPro)
      : await setStudioMachineDefault(studioId, step.modelId, studioMachineRpc, sandboxPro);
    if (write.ok) continue;
    if (i === 0) return { ok: false, error: write.error };
    revalidatePath("/settings/machines");
    const fresh = await readStudioMachineSettings(studioId, studioMachineRpc);
    const partly = `Only part of your changes could be saved. ${stepNotSaved(step)}`;
    return fresh
      ? { ok: false, error: `${partly} The switches now show what is saved.`, state: { enabled: [...fresh.enabled], defaultModel: fresh.defaultModel } }
      : { ok: false, error: `${partly} Please refresh the page.` };
  }
  if (steps.length === 0) return { ok: true, state: { enabled: [...current.enabled], defaultModel: current.defaultModel } };
  revalidatePath("/settings/machines");
  const fresh = await readStudioMachineSettings(studioId, studioMachineRpc);
  if (!fresh) return { ok: false, error: NOT_RELOADED };
  return { ok: true, state: { enabled: [...fresh.enabled], defaultModel: fresh.defaultModel } };
}
