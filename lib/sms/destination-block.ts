import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isUsSmsNumber } from "./phone";
import { normalizePhoneForSms } from "./twilio";

export const US_CARRIER_BLOCK_ERROR_CODE = 30034;

const CHECK_BOUND_MS = 1_000;
const NANP_TOLL_FREE = /^\+1(800|833|844|855|866|877|888)[2-9][0-9]{6}$/;

export type SmsSenderIdentity = { messagingServiceSid: string | null; senderE164: string | null };

// Security: the number the text leaves from, or null; a Messaging Service alone says nothing about it.
export function smsSendingNumber(sender: SmsSenderIdentity): string | null {
  return normalizePhoneForSms(sender.senderE164);
}

// Constraint: sendSmsSafely sends a Messaging Service with no From, so its number is unknown: fail closed.
export function platformSmsSender(env: NodeJS.ProcessEnv = process.env): SmsSenderIdentity {
  const messagingServiceSid = env.TWILIO_MESSAGING_SERVICE_SID?.trim() || null;
  return { messagingServiceSid, senderE164: messagingServiceSid ? null : normalizePhoneForSms(env.TWILIO_FROM_NUMBER ?? null) };
}

function smsSenderReachesUs(number: string): boolean {
  return isUsSmsNumber(number) || NANP_TOLL_FREE.test(number);
}

// Constraint: US carriers block a Canadian sender's text to a US number (30034), and it is still billed.
export function isUsDestinationFromCanadianSender(to: string, sender: SmsSenderIdentity): boolean {
  const destination = normalizePhoneForSms(to);
  if (destination === null || !isUsSmsNumber(destination)) return false;
  const number = smsSendingNumber(sender);
  return number === null || !smsSenderReachesUs(number);
}

function isMissingObject(error: { code?: unknown } | null | undefined): boolean {
  const code = error?.code;
  return code === "PGRST202" || code === "PGRST205" || code === "42883" || code === "42P01";
}

function log(event: string, fields: Record<string, unknown>): void {
  console.error(JSON.stringify({ event, ...fields, timestamp: new Date().toISOString() }));
}

type BoundedRpc = { ok: true; data: unknown } | { ok: false; shape: "timeout" | "rpc_error" | "threw" | "missing" };

// Constraint: every call here is bounded, so a hung database never holds a send or the status callback open.
async function boundedRpc(
  call: () => PromiseLike<{ data: unknown; error: { code?: unknown } | null }>,
): Promise<BoundedRpc> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), CHECK_BOUND_MS);
    });
    const answer = await Promise.race([call(), timeout]);
    if (answer === "timeout") return { ok: false, shape: "timeout" };
    if (answer.error) return { ok: false, shape: isMissingObject(answer.error) ? "missing" : "rpc_error" };
    return { ok: true, data: answer.data };
  } catch {
    return { ok: false, shape: "threw" };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

// Constraint: cost control, not consent; a failed or missing read means not blocked.
export async function isSmsDestinationBlocked(
  admin: SupabaseClient,
  input: { studioId: string; to: string; sender: SmsSenderIdentity },
): Promise<boolean> {
  const senderKey = smsSendingNumber(input.sender);
  if (!senderKey) return true;
  if (isUsDestinationFromCanadianSender(input.to, input.sender)) return true;
  const answer = await boundedRpc(() =>
    admin.rpc("sms_destination_blocked", {
      p_studio_id: input.studioId,
      p_sender_key: senderKey,
      p_destination: input.to,
    }),
  );
  if (!answer.ok) {
    if (answer.shape !== "missing") log("sms_destination_block_check_failed", { shape: answer.shape });
    return false;
  }
  return answer.data === true;
}

// Security: the callback blocks the pair noted here, not the subject's current number.
export async function noteSmsSendDestination(
  admin: SupabaseClient,
  input: { messageId: string; to: string; sender: SmsSenderIdentity },
): Promise<void> {
  const senderKey = smsSendingNumber(input.sender);
  if (!senderKey) return;
  const answer = await boundedRpc(() =>
    admin.rpc("note_sms_send_destination", {
      p_message_id: input.messageId,
      p_sender_key: senderKey,
      p_destination: input.to,
    }),
  );
  if (!answer.ok && answer.shape !== "missing") log("sms_send_destination_note_failed", { shape: answer.shape });
}

export type DestinationBlockResult =
  | "blocked"
  | "not_blocking"
  | "no_destination"
  | "unknown_message"
  | "invalid_input";
const BLOCK_RESULTS = new Set<string>(["blocked", "not_blocking", "no_destination", "unknown_message", "invalid_input"]);

// Security: SQL reads the sender and destination noted at send time; no number passes through here.
export async function recordSmsDestinationBlock(
  admin: SupabaseClient,
  input: { messageId: string },
): Promise<DestinationBlockResult | null> {
  const answer = await boundedRpc(() =>
    admin.rpc("record_sms_destination_block", {
      p_message_id: input.messageId,
    }),
  );
  if (!answer.ok) {
    if (answer.shape !== "missing") log("sms_destination_block_record_failed", { shape: answer.shape });
    return null;
  }
  if (typeof answer.data === "string" && BLOCK_RESULTS.has(answer.data)) return answer.data as DestinationBlockResult;
  log("sms_destination_block_record_failed", { shape: "unknown_result" });
  return null;
}
