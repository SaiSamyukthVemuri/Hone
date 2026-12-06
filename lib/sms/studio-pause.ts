import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";

// HON-93 / 0427: whether an operator has paused this studio's SMS (scripts/sms-studio-pause.mjs, docs/runbooks/sms-account-suspension.md).
// The send paths that resolve the studio's sender are paused inside SQL (resolve_approved_studio_sms_sender). Texts that do NOT resolve
// a sender ask here before any provider call: the waitlist Verify code (lib/waitlist/mobile-verification-flow.ts) and the provisioning or
// adoption test text (lib/sms/provisioning.ts, lib/sms/adoption.ts).
//
// FAIL CLOSED: an error, a throw or an answer this file does not recognise counts as PAUSED, so nothing is sent.

/** The refusal a provisioning or adoption attempt returns for a paused studio, before any claim, purchase or test text. */
export const STUDIO_SMS_PAUSED = "studio_sms_paused" as const;

export async function studioSmsPaused(studioId: string): Promise<boolean> {
  try {
    const { data, error } = await createAdminClient().rpc("studio_sms_pause_state", { p_studio_id: studioId });
    const paused = (data as { paused?: unknown } | null)?.paused;
    if (error || typeof paused !== "boolean") return true;
    return paused;
  } catch {
    return true;
  }
}
