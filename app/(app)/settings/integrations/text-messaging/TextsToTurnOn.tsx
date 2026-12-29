import { createAdminClient } from "@/lib/supabase/admin-server";
import { ownerCanTurnOnTexts } from "@/lib/sms/texting-overview-read";
import { TurnOnTexts } from "./TurnOnTexts";

// Constraint: only for the studio's owner. An unreadable answer shows nothing here; the text messages page says so.
export async function TextsToTurnOn({ studioId }: { studioId: string }) {
  try {
    const offered = await ownerCanTurnOnTexts(createAdminClient(), studioId);
    return offered ? <TurnOnTexts /> : null;
  } catch {
    return null;
  }
}
