"use server";

import { revalidatePath } from "next/cache";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { PLATFORM_FEE_BPS } from "@/lib/billing/platform-fee";
import { PLATFORM_FEE_WORDING_VERSION } from "@/lib/billing/platform-fee-copy";
import { dbErrorCode, thrownErrorClass } from "@/lib/logging/error-class";
import { recordOpsAlert } from "@/lib/ops/alerts";

export type AcceptPlatformFeeResult = { ok: true } | { ok: false; error: string };

const OWNER_ONLY = "Only the studio owner can accept this fee.";
const NOT_SAVED = "Your answer could not be saved. Nothing was changed. Try again in a moment.";

export async function acceptPlatformFeeAction(): Promise<AcceptPlatformFeeResult> {
  try {
    const { practitioner, studio } = await getCurrentPractitionerWithStudio();
    if (practitioner.role !== "owner") return { ok: false, error: OWNER_ONLY };
    const { data, error } = await createAdminClient().rpc("accept_studio_platform_fee", {
      p_studio_id: studio.id, p_practitioner_id: practitioner.id, p_fee_bps: PLATFORM_FEE_BPS, p_wording_version: PLATFORM_FEE_WORDING_VERSION,
    });
    if (error || (data !== "ok" && data !== "already_accepted")) {
      console.error(JSON.stringify({ event: "platform_fee_acceptance_failed", code: error ? dbErrorCode(error) : data, studioId: studio.id }));
      return { ok: false, error: data === "not_owner" ? OWNER_ONLY : NOT_SAVED };
    }
    if (data === "ok") {
      await recordOpsAlert({
        severity: "info", event: "platform_fee_accepted", message: "A studio owner accepted the platform fee. Switching it on for the studio is a separate step.",
        studioId: studio.id, route: "app/(app)/settings/payments", safeDetails: { fee_bps: PLATFORM_FEE_BPS, wording_version: PLATFORM_FEE_WORDING_VERSION },
      });
    }
    revalidatePath("/settings/payments", "layout");
    return { ok: true };
  } catch (err) {
    console.error(JSON.stringify({ event: "platform_fee_acceptance_failed", errorClass: thrownErrorClass(err) }));
    return { ok: false, error: NOT_SAVED };
  }
}
