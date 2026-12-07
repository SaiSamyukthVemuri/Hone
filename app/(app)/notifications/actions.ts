"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { scopeNotificationsToViewer } from "@/lib/notifications/owner-only-events";

export type MarkAllReadResult =
  | { ok: true; updated: number }
  | { ok: false; error: string };

export async function markAllNotificationsAsReadAction(): Promise<MarkAllReadResult> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  const supabase = await createClient();
  const nowIso = new Date().toISOString();
  const { data, error } = await scopeNotificationsToViewer(
    supabase
      .from("practitioner_notifications")
      .update({ read_at: nowIso })
      .eq("studio_id", studio.id)
      .is("read_at", null),
    practitioner.role === "owner",
    practitioner.id,
  ).select("id");
  if (error) {
    return {
      ok: false,
      error:
        "Couldn't mark notifications read. Please refresh and try again.",
    };
  }
  revalidatePath("/notifications");
  revalidatePath("/", "layout");
  return { ok: true, updated: data?.length ?? 0 };
}
