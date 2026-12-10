import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { normalizePhoneForSms } from "./twilio";

export const US_CARRIER_BLOCK_ERROR_CODE = 30034;

const MESSAGING_SERVICE_SID_RE = /^MG[0-9a-fA-F]{32}$/;
const CHECK_BOUND_MS = 1_000;

function senderKeyFrom(messagingServiceSid: unknown, fromNumber: unknown): string | null {
  if (typeof messagingServiceSid === "string" && messagingServiceSid.length > 0) {
    return MESSAGING_SERVICE_SID_RE.test(messagingServiceSid) ? messagingServiceSid : null;
  }
  if (typeof fromNumber === "string" && fromNumber.length > 0) {
    return normalizePhoneForSms(fromNumber);
  }
  return null;
}

// Constraint: same sender precedence as sendSmsSafely, or a block would never match the sender that was used.
export function currentSmsSenderKey(env: NodeJS.ProcessEnv = process.env): string | null {
  return senderKeyFrom(env.TWILIO_MESSAGING_SERVICE_SID, env.TWILIO_FROM_NUMBER);
}

function isMissingObject(error: { code?: unknown } | null | undefined): boolean {
  const code = error?.code;
  return code === "PGRST202" || code === "PGRST205" || code === "42883" || code === "42P01";
}

function log(event: string, fields: Record<string, unknown>): void {
  console.error(JSON.stringify({ event, ...fields, timestamp: new Date().toISOString() }));
}

// Constraint: cost control, not consent; a failed or missing read means not blocked.
export async function isSmsDestinationBlocked(
  admin: SupabaseClient,
  input: { studioId: string; to: string },
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  const senderKey = currentSmsSenderKey(env);
  if (!senderKey) return false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), CHECK_BOUND_MS);
    });
    const answer = await Promise.race([
      admin.rpc("sms_destination_blocked", {
        p_studio_id: input.studioId,
        p_sender_key: senderKey,
        p_destination: input.to,
      }),
      timeout,
    ]);
    if (answer === "timeout") {
      log("sms_destination_block_check_failed", { shape: "timeout" });
      return false;
    }
    if (answer.error) {
      if (!isMissingObject(answer.error)) log("sms_destination_block_check_failed", { shape: "rpc_error" });
      return false;
    }
    return answer.data === true;
  } catch {
    log("sms_destination_block_check_failed", { shape: "threw" });
    return false;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export type DestinationBlockResult =
  | "blocked"
  | "not_blocking"
  | "no_destination"
  | "unknown_message"
  | "invalid_input";
const BLOCK_RESULTS = new Set<string>(["blocked", "not_blocking", "no_destination", "unknown_message", "invalid_input"]);

// Security: SQL reads the destination from the ledger row; no number passes through here.
export async function recordSmsDestinationBlock(
  admin: SupabaseClient,
  input: { messageId: string; senderKey: string },
): Promise<DestinationBlockResult | null> {
  try {
    const { data, error } = await admin.rpc("record_sms_destination_block", {
      p_message_id: input.messageId,
      p_sender_key: input.senderKey,
    });
    if (error) {
      if (!isMissingObject(error)) log("sms_destination_block_record_failed", { shape: "rpc_error" });
      return null;
    }
    if (typeof data === "string" && BLOCK_RESULTS.has(data)) return data as DestinationBlockResult;
    log("sms_destination_block_record_failed", { shape: "unknown_result" });
    return null;
  } catch {
    log("sms_destination_block_record_failed", { shape: "threw" });
    return null;
  }
}
