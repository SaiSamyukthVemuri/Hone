"use server";

import { revalidatePath } from "next/cache";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { readStudioMachineSettings, setStudioMachineDefault, setStudioMachineModel, type SettingsWrite } from "@/lib/machines/studio-machine-settings";
import { studioMachineRpc } from "@/lib/machines/studio-machine-rpc";
import type { StudioMachinesResult } from "@/components/machines/studio-machines-form";

// MODULE-SCOPE SERVER ACTIONS. Nothing is captured: the studio and the owner are derived from the SIGNED-IN session on every call, and only the
// values being changed are accepted from the browser. The database re-checks an active owner of that studio.
const NOT_OWNER = "Only studio owners can change machines.";

async function afterWrite(studioId: string, write: SettingsWrite): Promise<StudioMachinesResult> {
  if (!write.ok) return write;
  const fresh = await readStudioMachineSettings(studioId, studioMachineRpc);
  if (!fresh) return { ok: false, error: "Your machine settings were saved but could not be reloaded. Please refresh the page." };
  revalidatePath("/settings/machines");
  return { ok: true, state: { enabled: [...fresh.enabled], defaultModel: fresh.defaultModel } };
}

export async function setStudioMachineModelAction(modelId: string, enabled: boolean): Promise<StudioMachinesResult> {
  const who = await requirePractitionerWithStudio();
  if (who.practitioner.role !== "owner") return { ok: false, error: NOT_OWNER };
  if (typeof modelId !== "string" || typeof enabled !== "boolean") return { ok: false, error: "Your machine settings could not be saved. Nothing was changed." };
  return afterWrite(who.studio.id, await setStudioMachineModel(who.studio.id, modelId, enabled, studioMachineRpc));
}

export async function setStudioMachineDefaultAction(modelId: string): Promise<StudioMachinesResult> {
  const who = await requirePractitionerWithStudio();
  if (who.practitioner.role !== "owner") return { ok: false, error: NOT_OWNER };
  if (typeof modelId !== "string") return { ok: false, error: "Your machine settings could not be saved. Nothing was changed." };
  return afterWrite(who.studio.id, await setStudioMachineDefault(who.studio.id, modelId, studioMachineRpc));
}
