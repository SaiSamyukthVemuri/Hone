import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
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
    return (await readStudioSmsPauseState(createAdminClient(), studioId)) !== "not_paused";
  } catch {
    return true;
  }
}

/**
 * The pause state as read, for DISPLAY: "unknown" is never shown as a pause (Privacy addendum L: the legacy-grace notice says "paused"
 * only when the database says so). A send gate must use studioSmsPaused, which counts "unknown" as paused.
 */
export async function readStudioSmsPauseState(admin: SupabaseClient, studioId: string): Promise<"paused" | "not_paused" | "unknown"> {
  try {
    const { data, error } = await admin.rpc("studio_sms_pause_state", { p_studio_id: studioId });
    const paused = (data as { paused?: unknown } | null)?.paused;
    if (error || typeof paused !== "boolean") return "unknown";
    return paused ? "paused" : "not_paused";
  } catch {
    return "unknown";
  }
}
