import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";


export type StudioSenderRefusal =
  | "no_active_sender"
  | "ambiguous_active_sender"
  | "read_failed";

export type StudioSenderResolution =
  | { ok: true; messagingServiceSid: string; senderE164: string }
  | { ok: false; reason: StudioSenderRefusal };

type SenderRow = { messaging_service_sid: string | null; phone_number: string | null };

const E164 = /^\+[1-9][0-9]{7,14}$/;

export async function resolveStudioSmsSender(
  admin: SupabaseClient,
  studioId: string,
): Promise<StudioSenderResolution> {
  if (typeof studioId !== "string" || studioId.trim().length === 0) {
    return { ok: false, reason: "read_failed" };
  }

  const { data, error } = await admin.rpc("resolve_approved_studio_sms_sender", {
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

  const number = (data[0] as SenderRow | null)?.phone_number;
  if (typeof number !== "string" || !E164.test(number)) {
    return { ok: false, reason: "read_failed" };
  }

  return { ok: true, messagingServiceSid: sid, senderE164: number };
}

export function skipReasonForSenderRefusal(
  reason: StudioSenderRefusal,
): "no_approved_sender" | "sender_read_failed" {
  return reason === "no_active_sender" ? "no_approved_sender" : "sender_read_failed";
}

export function studioSenderAllowsSend(
  resolution: StudioSenderResolution,
): resolution is { ok: true; messagingServiceSid: string; senderE164: string } {
  return resolution.ok === true;
}
