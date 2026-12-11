import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin-server";


export const STUDIO_SMS_PAUSED = "studio_sms_paused" as const;

export async function studioSmsPaused(studioId: string): Promise<boolean> {
  try {
    return (await readStudioSmsPauseState(createAdminClient(), studioId)) !== "not_paused";
  } catch {
    return true;
  }
}

export async function studioHasApprovedOwnSender(studioId: string): Promise<boolean> {
  try {
    const { data, error } = await createAdminClient().rpc("resolve_approved_studio_sms_sender", { p_studio_id: studioId });
    return !error && Array.isArray(data) && data.length === 1;
  } catch {
    return false;
  }
}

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

export async function readLegacyStopSender(admin: SupabaseClient): Promise<{ ok: true; sender: string | null } | { ok: false }> {
  try {
    const { data, error } = await admin.rpc("sms_legacy_stop_sender");
    const sender = (data as { sender?: unknown } | null)?.sender;
    if (error || (sender !== null && typeof sender !== "string")) return { ok: false };
    return { ok: true, sender };
  } catch {
    return { ok: false };
  }
}
