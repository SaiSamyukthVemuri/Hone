"use server";

import { revalidatePath } from "next/cache";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { setStudioDefaultUnit } from "@/lib/machines/studio-default-unit";
import { studioMachineRpc } from "@/lib/machines/studio-machine-rpc";

export async function saveStudioDefaultMachineAction(unitId: string | null): Promise<{ ok: true } | { ok: false; error: string }> {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") return { ok: false, error: "Only studio owners can choose the default machine." };
  if (unitId !== null && (typeof unitId !== "string" || unitId.length === 0)) {
    return { ok: false, error: "The default machine could not be saved. Nothing was changed." };
  }
  const res = await setStudioDefaultUnit(studio.id, unitId, studioMachineRpc);
  if (res.ok) revalidatePath("/settings/machines");
  return res;
}
