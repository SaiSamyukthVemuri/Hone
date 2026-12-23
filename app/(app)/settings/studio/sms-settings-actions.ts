"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { dbErrorCode } from "@/lib/logging/error-class";
import { fallbacksClearedBy } from "@/lib/messages/channel-mode";
import { mayTurnOnTexts, TEXTS_BEING_PREPARED } from "@/lib/sms/new-studio-texts";

export type SmsSettingsResult = { ok: true } | { ok: false; error: string };

const KEYS = [
  "send_confirmation_sms",
  "send_24h_sms_reminders",
  "send_2h_sms_reminders",
] as const;

export async function setStudioSmsSettingsAction(
  formData: FormData,
): Promise<SmsSettingsResult> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return { ok: false, error: "Only studio owners can change text message settings." };
  }

  const next: Record<(typeof KEYS)[number], boolean> = {
    send_confirmation_sms: false,
    send_24h_sms_reminders: false,
    send_2h_sms_reminders: false,
  };
  for (const key of KEYS) {
    const raw = formData.get(key);
    if (raw !== "true" && raw !== "false") {
      return { ok: false, error: "Could not save settings. Please try again." };
    }
    next[key] = raw === "true";
  }
  if (!mayTurnOnTexts(studio, next)) return { ok: false, error: TEXTS_BEING_PREPARED };

  const supabase = await createClient();
  const { error } = await supabase.from("studios").update({ ...next, ...fallbacksClearedBy(next) }).eq("id", studio.id);
  if (error) {
    console.error(
      JSON.stringify({
        event: "studio_sms_settings_update_failed",
        code: dbErrorCode(error),
        studioId: studio.id,
        timestamp: new Date().toISOString(),
      }),
    );
    return { ok: false, error: "Could not save settings. Please try again." };
  }

  revalidatePath("/settings/studio", "layout");
  return { ok: true };
}
