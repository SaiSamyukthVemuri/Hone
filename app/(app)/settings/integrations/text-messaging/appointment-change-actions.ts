"use server";

import { revalidatePath } from "next/cache";
import { ACTION_OK, actionFailed, type ActionResult } from "@/lib/actions/action-result";
import { saveAppointmentChangeSettings, type AppointmentChangeSettings } from "@/lib/sms/appointment-change";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";
import { canEnableTextSetting } from "./text-setting-permission";

export async function saveAppointmentChangeSwitch(
  expectedStudioId: string, setting: keyof AppointmentChangeSettings, enabled: boolean,
): Promise<ActionResult> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (studio.id !== expectedStudioId || practitioner.studio_id !== studio.id || practitioner.active !== true ||
      practitioner.role !== "owner" || !practitioner.user_id) {
    return actionFailed("Only this studio’s owner can change these settings.");
  }
  if ((setting !== "cancellations" && setting !== "reschedules") || typeof enabled !== "boolean") {
    return actionFailed("Reload the page to review your settings.");
  }
  try {
    if (enabled && !await canEnableTextSetting(practitioner, studio.id)) {
      return actionFailed("We couldn’t confirm that texting is active. Check your setup and try again.");
    }
    const result = await saveAppointmentChangeSettings(await createClient(), studio.id, { [setting]: enabled });
    if (!result || result[setting] !== enabled) return actionFailed("Reload the page to check whether this setting saved.");
    revalidatePath("/settings", "layout");
    return ACTION_OK;
  } catch {
    return actionFailed("We couldn’t confirm the change. Reload the page to check your settings.");
  }
}
