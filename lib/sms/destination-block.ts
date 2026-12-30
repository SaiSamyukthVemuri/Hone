import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isSmsDestinationInScope, normalizePhoneForSms } from "./phone";
import { sharedNumberHoldOn } from "./shared-number-day";
import type { TwilioAccount } from "./twilio-account";

export const US_CARRIER_BLOCK_ERROR_CODE = 30034;
export const LANDLINE_ERROR_CODE = 30006;

// Constraint: 30005 stays out, it can be a phone that is off, and Twilio advises another try.
const BLOCKING_ERROR_CODES: ReadonlySet<number | null> = new Set([US_CARRIER_BLOCK_ERROR_CODE, LANDLINE_ERROR_CODE]);
export const isBlockingErrorCode = (code: number | null): boolean => BLOCKING_ERROR_CODES.has(code);

const CHECK_BOUND_MS = 1_000;
const NANP_TOLL_FREE = /^\+1(800|833|844|855|866|877|888)[2-9][0-9]{6}$/;

export type SmsSenderIdentity = { messagingServiceSid: string | null; senderE164: string | null };

export const isUsSmsNumber = (e164: string) => isSmsDestinationInScope(e164, new Set(["US"] as const));

// Constraint: US carriers block a Canadian sender's text to a US number (30034), and it is still billed.
export function isUsDestinationFromCanadianSender(to: string, sender: SmsSenderIdentity): boolean {
  const destination = normalizePhoneForSms(to);
  if (destination === null || !isUsSmsNumber(destination)) return false;
  const number = normalizePhoneForSms(sender.senderE164);
  return number === null || !(isUsSmsNumber(number) || NANP_TOLL_FREE.test(number));
}

function isMissingObject(error: { code?: unknown }): boolean {
  const code = error.code;
  return code === "PGRST202" || code === "PGRST205" || code === "42883" || code === "42P01";
}

function log(event: string, fields: Record<string, unknown>): void {
  console.error(JSON.stringify({ event, ...fields, timestamp: new Date().toISOString() }));
}

type BoundedRpc = { ok: true; data: unknown } | { ok: false; shape: "timeout" | "rpc_error" | "threw" | "missing" };

// Constraint: every call here is bounded, so a hung database never holds a send or the callback open.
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
  input: { studioId: string; to: string; senderE164: string },
): Promise<boolean> {
  const answer = await boundedRpc(() =>
    admin.rpc("sms_destination_blocked", {
      p_studio_id: input.studioId,
      p_sender_key: input.senderE164,
      p_destination: input.to,
    }),
  );
  if (!answer.ok) {
    if (answer.shape !== "missing") log("sms_destination_block_check_failed", { shape: answer.shape });
    return false;
  }
  return answer.data === true;
}

// Constraint: for a notice only; a failed or missing read shows nothing.
export async function isLandlineDestination(admin: SupabaseClient, input: { studioId: string; to: string }): Promise<boolean> {
  const answer = await boundedRpc(() => admin.rpc("sms_destination_is_landline", { p_studio_id: input.studioId, p_destination: input.to }));
  if (!answer.ok && answer.shape !== "missing") log("sms_landline_read_failed", { shape: answer.shape });
  return answer.ok && answer.data === true;
}

// Security: the callback blocks the pair noted here, not the subject's current number.
export async function noteSmsSendDestination(
  admin: SupabaseClient,
  input: { messageId: string | null; to: string; senderE164: string; account: TwilioAccount },
): Promise<boolean> {
  // Security: a shared send needs a durable link to find missed stops in this studio's account.
  const required = input.account.owner === "hone" && sharedNumberHoldOn();
  if (!input.messageId) return !required;
  const answer = await boundedRpc(() =>
    admin.rpc("note_sms_send_destination", {
      p_message_id: input.messageId,
      p_sender_key: input.senderE164,
      p_destination: input.to,
    }),
  );
  if (!answer.ok && answer.shape !== "missing") log("sms_send_destination_note_failed", { shape: answer.shape });
  return !required || (answer.ok && answer.data === true);
}

const BLOCK_RESULTS = ["blocked", "not_blocking", "no_destination", "unknown_message", "invalid_input"] as const;
export type DestinationBlockResult = (typeof BLOCK_RESULTS)[number];

// Security: SQL reads the sender and destination noted at send time; no number passes through here.
export async function recordSmsDestinationBlock(
  admin: SupabaseClient,
  input: { messageId: string },
): Promise<DestinationBlockResult | null> {
  const answer = await boundedRpc(() => admin.rpc("record_sms_destination_block", { p_message_id: input.messageId }));
  if (!answer.ok) {
    if (answer.shape !== "missing") log("sms_destination_block_record_failed", { shape: answer.shape });
    return null;
  }
  const result = BLOCK_RESULTS.find((r) => r === answer.data);
  if (!result) log("sms_destination_block_record_failed", { shape: "unknown_result" });
  return result ?? null;
}
