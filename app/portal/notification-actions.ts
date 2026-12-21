"use server";

import { revalidatePath } from "next/cache";
import { ACTION_OK, actionFailed, type ActionResult } from "@/lib/actions/action-result";
import { requirePortalSessionForAction } from "@/lib/portal/session";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { getReminderOptions } from "@/lib/portal/reminder-options";
import { isReminder, type Reminder } from "@/lib/portal/reminder-preferences";

export async function saveReminderChoice(
  expectedClientId: string, reminder: Reminder, enabled: boolean,
): Promise<ActionResult> {
  const access = await requirePortalSessionForAction("Please sign in again.");
  if (!access.ok) return actionFailed(access.error);
  const { studioId, clientId } = access.session;
  if (expectedClientId !== clientId || !isReminder(reminder) || typeof enabled !== "boolean") {
    return actionFailed("Please reload your notification settings.");
  }
  const admin = createAdminClient();
  // Security: Never grant SMS consent or reverse a STOP through a reminder control.
  if (enabled) {
    const options = await getReminderOptions(admin, studioId, clientId);
    if (!options?.offered[reminder] || (reminder.startsWith("sms_") && options.smsNotice)) {
      return actionFailed("This reminder is unavailable. Reload the page to see current options.");
    }
  }
  const { data, error } = await admin.from("client_reminder_preferences")
    .upsert({ studio_id: studioId, client_id: clientId, reminder, enabled, updated_at: new Date().toISOString() },
      { onConflict: "studio_id,client_id,reminder" })
    .select("enabled").single();
  if (error || data?.enabled !== enabled) return actionFailed("Please try again in a moment. If it keeps failing, contact your studio.");
  revalidatePath("/portal");
  return ACTION_OK;
}
