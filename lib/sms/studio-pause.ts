import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { readSharedNumberSetup } from "./shared-number-setup";
import { rpcAcrossStackSignatures } from "./stack-objects";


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
    const r = await rpcAcrossStackSignatures(createAdminClient(), "resolve_approved_studio_sms_sender", [{ p_studio_id: studioId }]);
    return r.ok && Array.isArray(r.data) && r.data.length === 1;
  } catch {
    return false;
  }
}

export async function studioHasApprovedSharedNumber(studioId: string): Promise<boolean> {
  try {
    return (await readSharedNumberSetup(createAdminClient(), studioId)).kind === "approved";
  } catch {
    return false;
  }
}

export async function readStudioSmsPauseState(admin: SupabaseClient, studioId: string): Promise<"paused" | "not_paused" | "unknown"> {
  const r = await rpcAcrossStackSignatures(admin, "studio_sms_pause_state", [{ p_studio_id: studioId }]);
  // Constraint: before 0427 is applied no pause exists, as in production today.
  if (!r.ok) return r.notApplied ? "not_paused" : "unknown";
  const paused = (r.data as { paused?: unknown } | null)?.paused;
  return typeof paused === "boolean" ? (paused ? "paused" : "not_paused") : "unknown";
}

export async function readLegacyStopSender(admin: SupabaseClient): Promise<{ ok: true; sender: string | null } | { ok: false }> {
  const r = await rpcAcrossStackSignatures(admin, "sms_legacy_stop_sender", [undefined]);
  if (!r.ok) return r.notApplied ? { ok: true, sender: null } : { ok: false };
  const sender = (r.data as { sender?: unknown } | null)?.sender;
  if (sender !== null && typeof sender !== "string") return { ok: false };
  return { ok: true, sender };
}
