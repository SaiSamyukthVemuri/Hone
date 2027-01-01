"use server";

import { revalidatePath } from "next/cache";
import { enrollCanadianTexting, readCanadianEnrollment } from "@/lib/sms/canadian-enrollment";
import { CANADIAN_ENROLLMENT, CANADIAN_OPENING } from "@/lib/sms/canadian-enrollment-copy";
import type { TurnOnResult } from "@/lib/sms/shared-texting";
import { ownerCanTurnOnTexts } from "@/lib/sms/texting-overview-read";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { IdentityRefusalError } from "@/lib/supabase/identity-refusal";
import { canadianOffer } from "./canadian-offer";

const CHANGED = "This offer has changed. Reload to review your studio and its text settings.";
const NOT_OPEN = "Texts aren't open for your studio right now. Nothing changed in your text or email settings.";

const REFUSED: Record<Exclude<TurnOnResult, "turned_on" | "on">, string> = {
  not_owner: "Only the studio owner can turn on texts.",
  no_plan: "Texts come with a Hone plan. Nothing changed in your text or email settings.",
  paused: "Hone has paused texts for your studio. Contact Hone support.",
  own_number: "Your studio already has its own number.",
  not_canadian: NOT_OPEN,
  studio_closed: NOT_OPEN,
  not_open: NOT_OPEN,
  off: NOT_OPEN,
  invalid_input: NOT_OPEN,
  failed: "We couldn’t confirm the change. Reload to check your settings. Try again if texts are still off.",
};

export async function turnOnTextsAction(proof: string): Promise<{ message: string | null }> {
  const identity = await getCurrentPractitionerWithStudio().catch((error: unknown) => {
    if (error instanceof IdentityRefusalError) return null;
    throw error;
  });
  if (!identity) return { message: CHANGED };
  const { practitioner, studio } = identity;
  if (practitioner.role !== "owner" || !practitioner.active || !practitioner.user_id ||
      practitioner.studio_id !== studio.id) return { message: REFUSED.not_owner };
  if (typeof proof !== "string" || !/^[a-f0-9]{64}$/.test(proof)) return { message: CHANGED };
  try {
    const admin = createAdminClient();
    const policy = await readCanadianEnrollment(admin, studio.id);
    if (!policy) return { message: REFUSED.failed };
    if (canadianOffer(studio, practitioner.user_id, policy).proof !== proof) return { message: CHANGED };
    if (policy.state !== "on") {
      if (policy.state !== "off") return { message: policy.state === "unreadable" || policy.state === "not_available" ? REFUSED.failed : REFUSED[policy.state] };
      if (!await ownerCanTurnOnTexts(admin, studio.id)) return { message: NOT_OPEN };
      const terms = policy.mode === "legacy" ? CANADIAN_OPENING : CANADIAN_ENROLLMENT;
      const result = await enrollCanadianTexting(admin, {
        studioId: studio.id,
        ownerUserId: practitioner.user_id,
        revision: policy.revision,
        version: terms.version,
        settings: {
          confirmation: studio.send_confirmation_sms === true,
          day: studio.send_24h_sms_reminders === true,
          hours: studio.send_2h_sms_reminders === true,
          waitlist: studio.send_waitlist_invitation_sms === true,
        },
      });
      if (result === "changed") return { message: CHANGED };
      if (result !== "turned_on" && result !== "on") return { message: REFUSED[result] };
    }
    revalidatePath("/settings", "layout");
    revalidatePath("/getting-started");
    return { message: null };
  } catch {
    return { message: REFUSED.failed };
  }
}
