"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { dbErrorCode } from "@/lib/logging/error-class";
import { isEmailSwitchKey } from "@/lib/messages/overview";
import { columnsForMode, fallbacksClearedBy, isChannelMode, isModeNotification } from "@/lib/messages/channel-mode";
import { mayTurnOnTexts, TEXTS_BEING_PREPARED } from "@/lib/sms/new-studio-texts";

export type MessageSwitchResult = { ok: true } | { ok: false; error: string };

export async function setMessageEmailSwitchAction(formData: FormData): Promise<MessageSwitchResult> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return { ok: false, error: "Only studio owners can change which messages are sent." };
  }
  const key = formData.get("key");
  const value = formData.get("value");
  if (!isEmailSwitchKey(key) || (value !== "true" && value !== "false")) {
    return { ok: false, error: "Could not save this change. Please try again." };
  }

  const supabase = await createClient();
  const { error } = await supabase
    .from("studios")
    .update({ [key]: value === "true", ...fallbacksClearedBy({ [key]: value === "true" }) })
    .eq("id", studio.id);
  if (error) {
    console.error(
      JSON.stringify({
        event: "studio_message_switch_update_failed",
        code: dbErrorCode(error),
        studioId: studio.id,
        timestamp: new Date().toISOString(),
      }),
    );
    return { ok: false, error: "Could not save this change. Please try again." };
  }

  revalidatePath("/settings/messages");
  revalidatePath("/settings/studio", "layout");
  return { ok: true };
}

export async function setMessageChannelModeAction(formData: FormData): Promise<MessageSwitchResult> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return { ok: false, error: "Only studio owners can change which messages are sent." };
  }
  const notification = formData.get("notification");
  const mode = formData.get("mode");
  if (!isModeNotification(notification) || !isChannelMode(mode)) {
    return { ok: false, error: "Could not save this change. Please try again." };
  }

  const next = columnsForMode(notification, mode);
  if (!mayTurnOnTexts(studio, next)) return { ok: false, error: TEXTS_BEING_PREPARED };

  const supabase = await createClient();
  const { error } = await supabase.from("studios").update(next).eq("id", studio.id);
  if (error) {
    console.error(
      JSON.stringify({
        event: "studio_message_mode_update_failed",
        code: dbErrorCode(error),
        studioId: studio.id,
        timestamp: new Date().toISOString(),
      }),
    );
    return { ok: false, error: "Could not save this change. Please try again." };
  }

  revalidatePath("/settings/messages");
  revalidatePath("/settings/studio", "layout");
  return { ok: true };
}
