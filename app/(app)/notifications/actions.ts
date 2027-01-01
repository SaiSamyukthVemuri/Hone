"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { scopeNotificationsToViewer } from "@/lib/notifications/owner-only-events";

export type MarkAllReadResult =
  | { ok: true; updated: number }
  | { ok: false; error: string };

const MARK_ALL_FAILED = "Couldn't mark notifications read. Please refresh and try again.";
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

export async function markAllNotificationsAsReadAction(newestShown: string): Promise<MarkAllReadResult> {
  if (typeof newestShown !== "string" || !TIMESTAMP.test(newestShown)) return { ok: false, error: MARK_ALL_FAILED };
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  const supabase = await createClient();
  const nowIso = new Date().toISOString();
  const { data, error } = await scopeNotificationsToViewer(
    supabase
      .from("practitioner_notifications")
      .update({ read_at: nowIso })
      .eq("studio_id", studio.id)
      .lte("created_at", newestShown)
      .is("read_at", null),
    practitioner.role === "owner",
    practitioner.id,
  ).select("id");
  if (error) return { ok: false, error: MARK_ALL_FAILED };
  revalidatePath("/notifications");
  revalidatePath("/", "layout");
  return { ok: true, updated: data?.length ?? 0 };
}

const NOTIFICATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type MarkReadResult = { ok: true; updated: number } | { ok: false };

export async function markNotificationReadAction(id: string): Promise<MarkReadResult> {
  if (typeof id !== "string" || !NOTIFICATION_ID.test(id)) return { ok: false };
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  const supabase = await createClient();
  const { data, error } = await scopeNotificationsToViewer(
    supabase
      .from("practitioner_notifications")
      .update({ read_at: new Date().toISOString() })
      .eq("id", id)
      .eq("studio_id", studio.id)
      .is("read_at", null),
    practitioner.role === "owner",
    practitioner.id,
  ).select("id");
  if (error) return { ok: false };
  revalidatePath("/notifications");
  revalidatePath("/", "layout");
  return { ok: true, updated: data?.length ?? 0 };
}
