import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { currentSmsSender } from "./consent-ledger";
import { studioUsesSharedSender } from "./studio-allowlist";
import { readLegacyStopSender, readStudioSmsPauseState } from "./studio-pause";

export type StudioSenderRefusal =
  | "no_active_sender"
  | "ambiguous_active_sender"
  | "read_failed";

// Constraint: an approved row wins; with none, only an allowlisted studio gets the shared From number.
export type StudioSenderResolution =
  | { ok: true; source: "studio"; messagingServiceSid: string; senderE164: string }
  | { ok: true; source: "shared"; messagingServiceSid: null; senderE164: string }
  | { ok: false; reason: StudioSenderRefusal };

type SenderRow = { messaging_service_sid: string | null; phone_number: string | null };

const E164 = /^\+[1-9][0-9]{7,14}$/;

export async function resolveStudioSmsSender(
  admin: SupabaseClient,
  studioId: string,
  env: Record<string, string | undefined> = process.env,
): Promise<StudioSenderResolution> {
  if (typeof studioId !== "string" || studioId.trim().length === 0) {
    return { ok: false, reason: "read_failed" };
  }

  const { data, error } = await admin.rpc("resolve_approved_studio_sms_sender", {
    p_studio_id: studioId,
  });

  if (error) return { ok: false, reason: "read_failed" };

  if (!Array.isArray(data)) return { ok: false, reason: "read_failed" };

  if (data.length === 0) return sharedSenderFor(admin, studioId, env);
  if (data.length > 1) return { ok: false, reason: "ambiguous_active_sender" };

  const sid = (data[0] as SenderRow | null)?.messaging_service_sid;

  if (typeof sid !== "string" || sid.trim().length === 0) {
    return { ok: false, reason: "read_failed" };
  }

  const number = (data[0] as SenderRow | null)?.phone_number;
  if (typeof number !== "string" || !E164.test(number)) {
    return { ok: false, reason: "read_failed" };
  }

  return { ok: true, source: "studio", messagingServiceSid: sid, senderE164: number };
}

async function sharedSenderFor(
  admin: SupabaseClient,
  studioId: string,
  env: Record<string, string | undefined>,
): Promise<StudioSenderResolution> {
  if (!studioUsesSharedSender(studioId, env)) return { ok: false, reason: "no_active_sender" };
  const from = currentSmsSender(env);
  if (from === null || !E164.test(from)) return { ok: false, reason: "no_active_sender" };
  const pause = await readStudioSmsPauseState(admin, studioId);
  if (pause === "unknown") return { ok: false, reason: "read_failed" };
  if (pause === "paused") return { ok: false, reason: "no_active_sender" };
  const legacy = await readLegacyStopSender(admin);
  if (!legacy.ok) return { ok: false, reason: "read_failed" };
  // Security: pre-stack STOPs are keyed to the number the operator named; any other shared number would skip them.
  if (legacy.sender !== null && legacy.sender !== from) return { ok: false, reason: "no_active_sender" };
  return { ok: true, source: "shared", messagingServiceSid: null, senderE164: from };
}

export function skipReasonForSenderRefusal(
  reason: StudioSenderRefusal,
): "no_approved_sender" | "sender_read_failed" {
  return reason === "no_active_sender" ? "no_approved_sender" : "sender_read_failed";
}

export function studioSenderAllowsSend(
  resolution: StudioSenderResolution,
): resolution is Extract<StudioSenderResolution, { ok: true }> {
  return resolution.ok === true;
}
