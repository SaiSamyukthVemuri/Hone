"use server";

import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio, listActiveStudioMemberships } from "@/lib/supabase/queries";
import { setSelectedStudioId } from "@/lib/supabase/selected-studio";
import { findRecordInOtherStudio, recordPath } from "@/lib/studio/record-in-other-studio";

// Switches to the studio that holds a record and opens it. Every input is re-checked here, because a form post can carry
// anything: the kind and id must form a fixed record path, the studio must be one of the viewer's active memberships, and
// the record must be in that studio. Anything else goes to the Dashboard with the selection unchanged.
export async function openRecordInStudioAction(formData: FormData): Promise<void> {
  // Only a signed-in practitioner working in a studio reaches the switch (the page that renders it requires the same).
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
