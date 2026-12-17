"use server";

import { WAITLIST_PATH } from "@/lib/waitlist/paths";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { dbErrorCode } from "@/lib/logging/error-class";
import { isMissingColumnError } from "@/lib/db/missing-column";

export type WaitlistClientEmailsResult = { ok: true } | { ok: false; error: string };

const KEYS = ["send_waitlist_invitation_reminder_email", "send_waitlist_withdrawn_email"] as const;
type Key = (typeof KEYS)[number];

export async function setWaitlistClientEmailAction(formData: FormData): Promise<WaitlistClientEmailsResult> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return { ok: false, error: "Only studio owners can change waitlist emails." };
  }
  const key = formData.get("key");
  const raw = formData.get("value");
  if (typeof key !== "string" || !(KEYS as readonly string[]).includes(key) || (raw !== "true" && raw !== "false")) {
    return { ok: false, error: "Could not save settings. Please try again." };
  }

  const supabase = await createClient();
  const { error } = await supabase
    .from("studios")
    .update({ [key as Key]: raw === "true" })
    .eq("id", studio.id);
  if (error) {
    if (isMissingColumnError(error, key)) {
      return { ok: false, error: "This setting isn't available yet." };
    }
    console.error(
      JSON.stringify({
        event: "studio_waitlist_client_email_update_failed",
        code: dbErrorCode(error),
        studioId: studio.id,
        timestamp: new Date().toISOString(),
      }),
    );
    return { ok: false, error: "Could not save settings. Please try again." };
  }

  revalidatePath(WAITLIST_PATH);
  return { ok: true };
}
