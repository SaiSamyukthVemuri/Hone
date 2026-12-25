import { createAdminClient } from "@/lib/supabase/admin-server";
import { ownerCanTurnOnTexts } from "@/lib/sms/texting-overview-read";
import { TurnOnTexts } from "./TurnOnTexts";

// Constraint: only for the studio's owner. An unreadable answer shows nothing here; the text messages page says so.
export async function TextsToTurnOn({ studioId }: { studioId: string }) {
  const offered = await ownerCanTurnOnTexts(createAdminClient(), studioId).catch(() => false);
  return offered ? <TurnOnTexts /> : null;
}
