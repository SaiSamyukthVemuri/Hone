"use server";

import { TEXTING_HREF } from "@/lib/sms/texting-overview";
import { WAITLIST_PATH } from "@/lib/waitlist/paths";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { dbErrorCode } from "@/lib/logging/error-class";

export type WaitlistTextsResult = { ok: true } | { ok: false; error: string };

export async function setWaitlistTextsAction(formData: FormData): Promise<WaitlistTextsResult> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return { ok: false, error: "Only studio owners can change waitlist texts." };
  }
  const raw = formData.get("send_waitlist_invitation_sms");
  if (raw !== "true" && raw !== "false") {
    return { ok: false, error: "Could not save settings. Please try again." };
  }

  const supabase = await createClient();
  const { error } = await supabase
    .from("studios")
    .update({ send_waitlist_invitation_sms: raw === "true" })
    .eq("id", studio.id);
  if (error) {
    console.error(
      JSON.stringify({
        event: "studio_waitlist_texts_update_failed",
        code: dbErrorCode(error),
        studioId: studio.id,
        timestamp: new Date().toISOString(),
      }),
    );
    return { ok: false, error: "Could not save settings. Please try again." };
  }

  revalidatePath(WAITLIST_PATH);
  revalidatePath(TEXTING_HREF);
  return { ok: true };
}
