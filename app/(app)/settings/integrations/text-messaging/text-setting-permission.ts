import "server-only";
import { readCanadianEnrollment } from "@/lib/sms/canadian-enrollment";
import { studioMaySendSms } from "@/lib/sms/studio-allowlist";
import { readStudioSmsCountry } from "@/lib/sms/studio-country";
import { resolveStudioSmsSender } from "@/lib/sms/studio-sender";
import { readUsTextingEntitlement } from "@/lib/sms/us-texting-entitlement";
import { createAdminClient } from "@/lib/supabase/admin-server";
import type { Practitioner } from "@/lib/types/database";

type Actor = Pick<Practitioner, "active" | "role" | "user_id" | "studio_id">;

// Security: only current owners can enable a setting. Turning one off never requires a working sender.
export async function canEnableTextSetting(practitioner: Actor, studioId: string): Promise<boolean> {
  if (practitioner.role !== "owner" || !practitioner.active || !practitioner.user_id || practitioner.studio_id !== studioId) return false;
  try {
    const admin = createAdminClient();
    const country = await readStudioSmsCountry(admin, studioId);
    if (country !== "CA" && country !== "US") return false;
    const sender = await resolveStudioSmsSender(admin, studioId);
    if (!sender.ok) return false;
    if (country === "US") {
      if (sender.source !== "studio") return false;
      const decision = await readUsTextingEntitlement(admin, studioId, "launch", practitioner.user_id);
      return decision === "legacy" || decision === "paid" || decision === "sponsored";
    }
    if (sender.source === "studio" || studioMaySendSms(studioId)) return true;
    return (await readCanadianEnrollment(admin, studioId))?.state === "on";
  } catch {
    return false;
  }
}
