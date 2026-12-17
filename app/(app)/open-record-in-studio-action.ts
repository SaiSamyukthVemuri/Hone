"use server";

import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio, listActiveStudioMemberships } from "@/lib/supabase/queries";
import { setSelectedStudioId } from "@/lib/supabase/selected-studio";
import { findRecordInOtherStudio, recordPath } from "@/lib/studio/record-in-other-studio";

// Security: every form field is re-checked; the studio must be an active membership holding the record.
export async function openRecordInStudioAction(formData: FormData): Promise<void> {
  await getCurrentPractitionerWithStudio();
  const kind = formData.get("kind");
  const id = formData.get("record_id");
  const studioId = formData.get("studio_id");
  const path = recordPath(kind, id);
  if (!path || typeof studioId !== "string") redirect("/dashboard");

  const target = (await listActiveStudioMemberships()).find((m) => m.studioId === studioId);
  if (!target) redirect("/dashboard");

  const supabase = await createClient();
  const found = await findRecordInOtherStudio(supabase, {
    kind: kind as "appointment" | "client",
    id: id as string,
    currentStudioId: null,
    memberships: [target],
  });
  if (!found) redirect("/dashboard");

  await setSelectedStudioId(found.studioId);
  redirect(path);
}
