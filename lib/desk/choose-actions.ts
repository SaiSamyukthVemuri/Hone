"use server";

import { redirect } from "next/navigation";
import { requireReceptionistChoice } from "@/lib/desk/guard";
import { setSelectedStudioId } from "@/lib/supabase/selected-studio";

export async function chooseDeskStudioAction(formData: FormData): Promise<void> {
  const studioId = formData.get("studio_id");
  const rows = await requireReceptionistChoice();
  if (typeof studioId !== "string" || !rows.some((r) => r.studio_id === studioId)) redirect("/desk/choose");
  await setSelectedStudioId(studioId as string);
  redirect("/desk");
}
