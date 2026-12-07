import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

export type StudioSenderRefusal =
  | "no_active_sender"
  /** More than one ACTIVE sender: a violated invariant. Never guess. */
  | "ambiguous_active_sender"
  /** The command errored, or returned a shape this file does not recognise. */
  | "read_failed";

export type StudioSenderResolution =
  | { ok: true; messagingServiceSid: string }
  | { ok: false; reason: StudioSenderRefusal };

type SenderRow = { messaging_service_sid: string | null };

export async function resolveStudioSmsSender(
  admin: SupabaseClient,
  studioId: string,
): Promise<StudioSenderResolution> {
  if (typeof studioId !== "string" || studioId.trim().length === 0) {
    return { ok: false, reason: "read_failed" };
  }

  const { data, error } = await admin.rpc("resolve_active_studio_sms_sender", {
    p_studio_id: studioId,
  });

  if (error) return { ok: false, reason: "read_failed" };

  if (!Array.isArray(data)) return { ok: false, reason: "read_failed" };

  if (data.length === 0) return { ok: false, reason: "no_active_sender" };
  if (data.length > 1) return { ok: false, reason: "ambiguous_active_sender" };

  const sid = (data[0] as SenderRow | null)?.messaging_service_sid;

  if (typeof sid !== "string" || sid.trim().length === 0) {
    return { ok: false, reason: "read_failed" };
  }

  return { ok: true, messagingServiceSid: sid };
}

export function studioSenderAllowsSend(
  resolution: StudioSenderResolution,
): resolution is { ok: true; messagingServiceSid: string } {
  return resolution.ok === true;
}
