import "server-only";
import { readCanadianEnrollment } from "@/lib/sms/canadian-enrollment";
import { studioMaySendSms } from "@/lib/sms/studio-allowlist";
import { readStudioSmsCountry } from "@/lib/sms/studio-country";
import { resolveStudioSmsSender } from "@/lib/sms/studio-sender";
import { pilotCovers, type TextKind } from "@/lib/sms/text-kinds";
import { ordinaryUsTextFunding, readUsSmsPilot } from "@/lib/sms/us-sms-pilot";
import { readUsTextingEntitlement } from "@/lib/sms/us-texting-entitlement";
import { createAdminClient } from "@/lib/supabase/admin-server";
import type { Practitioner } from "@/lib/types/database";

type Actor = Pick<Practitioner, "active" | "role" | "user_id" | "studio_id">;
type AppointmentRequest = { enabling: TextKind[]; proof: FormDataEntryValue | null };

// Security: only current owners can enable a setting. Turning one off never requires a working sender.
export async function canEnableTextSetting(practitioner: Actor, studioId: string, request?: AppointmentRequest): Promise<boolean> {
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
      if (decision !== "sponsored" && decision !== "paid") return decision === "legacy" && request?.proof == null;
      const pilot = await readUsSmsPilot(admin, studioId, practitioner.user_id);
      if (ordinaryUsTextFunding(decision, pilot)) return request?.proof == null;
      // Security: only a fresh appointment switch from this receipt can be enabled on this grant.
      if (decision !== "sponsored" || typeof pilot === "string" || pilot.receipt.state !== "accepted" || !request ||
          request.proof !== pilot.receipt.proof || request.enabling.length === 0) return false;
      return request.enabling.every(key => pilotCovers(pilot.receipt.choices, key));
    }
    if (request?.proof != null) return false;
    if (sender.source === "studio" || studioMaySendSms(studioId)) return true;
    return (await readCanadianEnrollment(admin, studioId))?.state === "on";
  } catch {
    return false;
  }
}
