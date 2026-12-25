"use server";

import { revalidatePath } from "next/cache";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { PLATFORM_FEE_BPS, platformFeeOn } from "@/lib/billing/platform-fee";
import { PLATFORM_FEE_ASK_SUPPORT, PLATFORM_FEE_CLOSED, PLATFORM_FEE_NOT_TICKED, PLATFORM_FEE_OTHER_WORDING, PLATFORM_FEE_WORDING_VERSION, platformFeeWordingRefused } from "@/lib/billing/platform-fee-copy";
import { dbErrorCode, thrownErrorClass } from "@/lib/logging/error-class";
import { recordOpsAlert } from "@/lib/ops/alerts";

export type AcceptPlatformFeeResult = { ok: true } | { ok: false; error: string };

const OWNER_ONLY = "Only the studio owner can accept this fee.";
const NOT_SAVED = "Your answer could not be saved. Nothing was changed. Try again in a moment.";

// Security: both values come from the browser. The words the owner saw must be the words this build saves.
export async function acceptPlatformFeeAction(form: FormData): Promise<AcceptPlatformFeeResult> {
  try {
    const { practitioner, studio } = await getCurrentPractitionerWithStudio();
    if (practitioner.role !== "owner") return { ok: false, error: OWNER_ONLY };
    // Constraint: a page from before the switch went off may still send an answer.
    if (!platformFeeOn()) return { ok: false, error: PLATFORM_FEE_CLOSED };
    if (form.get("agreed") !== "on") return { ok: false, error: PLATFORM_FEE_NOT_TICKED };
    if (form.get("wording") !== PLATFORM_FEE_WORDING_VERSION) return { ok: false, error: PLATFORM_FEE_OTHER_WORDING };
    if (platformFeeWordingRefused(PLATFORM_FEE_WORDING_VERSION)) return { ok: false, error: PLATFORM_FEE_ASK_SUPPORT };
    const admin = createAdminClient();
    const args = { p_studio_id: studio.id, p_practitioner_id: practitioner.id, p_fee_bps: PLATFORM_FEE_BPS, p_wording_version: PLATFORM_FEE_WORDING_VERSION };
    const opened = await admin.rpc("open_studio_platform_fee", args);
    // Constraint: after a first card payment or an operator's stop, this only accepts; an operator switches on.
    const { data, error } = opened.data === "not_new" || opened.data === "operator" ? await admin.rpc("accept_studio_platform_fee", args) : opened;
    if (error || (data !== "ok" && data !== "already_accepted")) {
      console.error(JSON.stringify({ event: "platform_fee_acceptance_failed", code: error ? dbErrorCode(error) : data, studioId: studio.id }));
      return { ok: false, error: data === "not_owner" ? OWNER_ONLY : data === "not_prepared" ? PLATFORM_FEE_ASK_SUPPORT : NOT_SAVED };
    }
    if (data === "ok") {
      await recordOpsAlert({
        severity: "info", event: "platform_fee_accepted", message: opened.data === "ok"
          ? "A studio owner accepted the platform fee. It is on for this studio, which has not taken a card payment yet."
          : "A studio owner accepted the platform fee. Switching it on for the studio is a separate step.",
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
