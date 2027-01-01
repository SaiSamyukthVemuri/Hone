"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { canEnableTextSetting } from "../integrations/text-messaging/text-setting-permission";
import { dbErrorCode } from "@/lib/logging/error-class";
import { TEXTING_HREF } from "@/lib/sms/texting-overview";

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
  if (formData.has("textingStudio") && formData.get("textingStudio") !== studio.id) {
    return { ok: false, error: "Reload to check the selected studio." };
  }
  if (practitioner.role !== "owner" || !practitioner.active || !practitioner.user_id || practitioner.studio_id !== studio.id) {
    return { ok: false, error: "Only studio owners can change text message settings." };
  }

  // Constraint: a switch that was not sent keeps its stored value, so a stale page cannot turn it off.
  const next: Partial<Record<(typeof KEYS)[number], boolean>> = {};
  for (const key of KEYS) {
    if (!formData.has(key)) continue;
    const raw = formData.get(key);
    if (raw !== "true" && raw !== "false") {
      return { ok: false, error: "Could not save settings. Please try again." };
    }
    next[key] = raw === "true";
  }
  if (Object.keys(next).length === 0) {
    return { ok: false, error: "Could not save settings. Please try again." };
  }

  const enabling = KEYS.filter(key => next[key] === true);
  if (enabling.length && !await canEnableTextSetting(practitioner, studio.id, {
    enabling, proof: formData.get("pilotProof"),
  })) {
    return { ok: false, error: "We couldn’t confirm that texting is available. Reload to check your settings." };
  }

  const supabase = await createClient();
  const { error } = await supabase.from("studios").update(next).eq("id", studio.id);
  if (error) {
    console.error(
      JSON.stringify({
        event: "studio_sms_settings_update_failed",
        code: dbErrorCode(error),
        timestamp: new Date().toISOString(),
      }),
    );
    return { ok: false, error: "Could not save settings. Please try again." };
  }

  revalidatePath("/settings/studio", "layout");
  revalidatePath(TEXTING_HREF);
  return { ok: true };
}
