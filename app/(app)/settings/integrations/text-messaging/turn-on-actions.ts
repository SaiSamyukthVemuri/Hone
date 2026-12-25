"use server";

import { revalidatePath } from "next/cache";
import { turnOnSharedTexting, type TurnOnResult } from "@/lib/sms/shared-texting";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";

const PAGE = "/settings/integrations/text-messaging";
const NOT_OPEN = "Texts aren't open for your studio right now. Nothing changed, and emails still go out.";

const REFUSED: Record<Exclude<TurnOnResult, "turned_on" | "on">, string> = {
  not_owner: "Only the studio owner can turn on texts.",
  no_plan: "Texts come with a Hone plan. Nothing changed, and emails still go out.",
  paused: "Hone has paused texts for your studio. Contact Hone support.",
  own_number: "Your studio already has its own number.",
  not_canadian: NOT_OPEN,
  studio_closed: NOT_OPEN,
  not_open: NOT_OPEN,
  off: NOT_OPEN,
  invalid_input: NOT_OPEN,
  failed: "Texts could not be turned on. Try again.",
};

export async function turnOnTextsAction(): Promise<{ message: string | null }> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner" || !practitioner.user_id) return { message: REFUSED.not_owner };
  const result = await turnOnSharedTexting(createAdminClient(), { studioId: studio.id, ownerUserId: practitioner.user_id });
  revalidatePath(PAGE);
  return { message: result === "turned_on" || result === "on" ? null : REFUSED[result] };
}
