import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { TEXTING_LIMIT_REACHED, TEXTING_NOT_ON } from "./texting-limit";
import type { SendSmsResult } from "./twilio";


export type AppointmentChangePurpose = "appointment_cancellation" | "appointment_reschedule";

export type SmsPurpose =
  | AppointmentChangePurpose
  | "appointment_confirmation"
  | "appointment_reminder_24h"
  | "appointment_reminder_2h"
  | "waitlist_invitation"
  | "waitlist_join_acknowledgement";

export type AppointmentSmsPurpose = Exclude<
  SmsPurpose,
  "waitlist_invitation" | "waitlist_join_acknowledgement" | AppointmentChangePurpose
>;

export const SMS_SKIP_REASONS = [
  "opted_out",
  "no_consent",
  "mobile_unverified",
  "invalid_phone",
  "non_production_deployment",
  "provider_not_configured",
  "suppression_check_failed",
  "no_approved_sender",
  "sender_read_failed",
  "studio_not_allowlisted",
  "destination_blocked",
  "quiet_hours",
  "reminder_superseded",
  "reminder_claim_unavailable",
] as const;
export const SMS_QUIET_HOURS_DEFERRED = "sms_quiet_hours_deferred";
export type SmsSkipReason = (typeof SMS_SKIP_REASONS)[number];

export type SmsSettleOutcome =
  | { outcome: "accepted"; providerMessageSid: string }
  | { outcome: "refused" | "unknown"; providerErrorCode?: number | null }
  | { outcome: "skipped"; skipReason: SmsSkipReason };

export type ProviderDeliveryStatus =
  | "queued"
  | "sending"
  | "sent"
  | "delivered"
  | "undelivered"
  | "failed";

export function normalizeTwilioMessageStatus(raw: unknown): ProviderDeliveryStatus | null {
  switch (raw) {
    case "accepted":
    case "scheduled":
    case "queued":
      return "queued";
    case "sending":
      return "sending";
    case "sent":
      return "sent";
    case "delivered":
    case "read":
      return "delivered";
    case "undelivered":
      return "undelivered";
    case "failed":
    case "canceled":
      return "failed";
    default:
      return null;
  }
}

export function isFailedDeliveryStatus(status: ProviderDeliveryStatus): boolean {
  return status === "undelivered" || status === "failed";
}

export const SMS_STATUS_CALLBACK_PATH = "/api/twilio/message-status";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MESSAGE_SID_RE = /^(SM|MM)[0-9a-fA-F]{32}$/;

export function isLedgerMessageId(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

export function isProviderMessageSid(value: unknown): value is string {
  return typeof value === "string" && MESSAGE_SID_RE.test(value);
}

export function smsStatusCallbackUrl(
  messageId: string,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  if (!isLedgerMessageId(messageId)) return null;
  const base = env.TWILIO_WEBHOOK_BASE_URL;
  if (!base) return null;
  let parsed: URL;
  try {
    parsed = new URL(base);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  return `${base.replace(/\/+$/, "")}${SMS_STATUS_CALLBACK_PATH}?m=${messageId}`;
}

export function settleOutcomeForSend(result: SendSmsResult): SmsSettleOutcome {
  if (result.ok) {
    return { outcome: "accepted", providerMessageSid: result.messageSid };
  }
  switch (result.attempt) {
    case "none":
      return {
        outcome: "skipped",
        skipReason:
          result.error === "sms_fenced_non_production"
            ? "non_production_deployment"
            : result.error === SMS_QUIET_HOURS_DEFERRED
              ? "quiet_hours"
              : result.error === TEXTING_LIMIT_REACHED || result.error === TEXTING_NOT_ON
                ? "no_approved_sender"
                : "provider_not_configured",
      };
    case "refused":
      return { outcome: "refused", providerErrorCode: result.providerErrorCode ?? null };
    case "ambiguous":
      return { outcome: "unknown", providerErrorCode: result.providerErrorCode ?? null };
  }
}


function logLedger(event: string, fields: Record<string, unknown>): void {
  console.error(JSON.stringify({ event, ...fields, timestamp: new Date().toISOString() }));
}

export async function beginAppointmentSmsMessage(
  admin: SupabaseClient,
  input: { studioId: string; appointmentId: string; purpose: AppointmentSmsPurpose },
): Promise<string | null> {
  try {
    const { data, error } = await admin.rpc("begin_appointment_sms_message", {
      p_studio_id: input.studioId,
      p_appointment_id: input.appointmentId,
      p_purpose: input.purpose,
    });
    if (error) {
      logLedger("sms_ledger_begin_failed", { purpose: input.purpose, shape: "rpc_error" });
      return null;
    }
    return isLedgerMessageId(data) ? data : null;
  } catch {
    logLedger("sms_ledger_begin_failed", { purpose: input.purpose, shape: "threw" });
    return null;
  }
}

export type WaitlistInvitationSmsTarget = {
  phone: string | null;
  smsConsentAt: string | null;
  smsOptedOutAt: string | null;
  mobileVerifiedAt: string | null;
  expiresAt: string;
};

export type WaitlistInvitationSmsClaim =
  | { result: "claimed"; messageId: string; target: WaitlistInvitationSmsTarget }
  | {
      result:
        | "already_claimed"
        | "not_found"
        | "not_live"
        | "studio_disabled"
        | "invalid_input";
    }
  | { result: "unavailable" };

const CLAIM_REFUSALS = new Set([
  "already_claimed",
  "not_found",
  "not_live",
  "studio_disabled",
  "invalid_input",
]);

function stringOrNull(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

export async function claimWaitlistInvitationSms(
  admin: SupabaseClient,
  input: { studioId: string; invitationId: string },
): Promise<WaitlistInvitationSmsClaim> {
  try {
    const { data, error } = await admin.rpc("claim_waitlist_invitation_sms", {
      p_studio_id: input.studioId,
      p_invitation_id: input.invitationId,
    });
    if (error) {
      logLedger("sms_invitation_claim_failed", { shape: "rpc_error" });
      return { result: "unavailable" };
    }
    const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null;
    const result = row?.result;
    if (result === "claimed") {
      const expiresAt = stringOrNull(row?.expires_at);
      if (!isLedgerMessageId(row?.message_id) || !expiresAt) {
        logLedger("sms_invitation_claim_failed", { shape: "malformed_claim" });
        return { result: "unavailable" };
      }
      return {
        result: "claimed",
        messageId: row.message_id as string,
        target: {
          phone: stringOrNull(row?.phone),
          smsConsentAt: stringOrNull(row?.sms_consent_at),
          smsOptedOutAt: stringOrNull(row?.sms_opted_out_at),
          mobileVerifiedAt: stringOrNull(row?.mobile_verified_at),
          expiresAt,
        },
      };
    }
    if (typeof result === "string" && CLAIM_REFUSALS.has(result)) {
      return { result } as WaitlistInvitationSmsClaim;
    }
    logLedger("sms_invitation_claim_failed", { shape: "unknown_result" });
    return { result: "unavailable" };
  } catch {
    logLedger("sms_invitation_claim_failed", { shape: "threw" });
    return { result: "unavailable" };
  }
}

export type WaitlistJoinAckSmsTarget = {
  phone: string | null;
  smsConsentAt: string | null;
  smsOptedOutAt: string | null;
  mobileVerifiedAt: string | null;
};

export type WaitlistJoinAckSmsClaim =
  | { result: "claimed"; messageId: string; target: WaitlistJoinAckSmsTarget }
  | {
      result:
        | "already_claimed"
        | "recently_acknowledged"
        | "not_eligible"
        | "not_fresh"
        | "studio_disabled"
        | "not_found"
        | "invalid_input";
    }
  | { result: "unavailable" };

const JOIN_ACK_CLAIM_REFUSALS = new Set([
  "already_claimed",
  "recently_acknowledged",
  "not_eligible",
  "not_fresh",
  "studio_disabled",
  "not_found",
  "invalid_input",
]);

export async function claimWaitlistJoinAckSms(
  admin: SupabaseClient,
  input: { studioId: string; entryId: string },
): Promise<WaitlistJoinAckSmsClaim> {
  try {
    const { data, error } = await admin.rpc("claim_waitlist_join_ack_sms", {
      p_studio_id: input.studioId,
      p_entry_id: input.entryId,
    });
    if (error) {
      logLedger("sms_join_ack_claim_failed", { shape: "rpc_error" });
      return { result: "unavailable" };
    }
    const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null;
    const result = row?.result;
    if (result === "claimed") {
      if (!isLedgerMessageId(row?.message_id)) {
        logLedger("sms_join_ack_claim_failed", { shape: "malformed_claim" });
        return { result: "unavailable" };
      }
      return {
        result: "claimed",
        messageId: row.message_id as string,
        target: {
          phone: stringOrNull(row?.phone),
          smsConsentAt: stringOrNull(row?.sms_consent_at),
          smsOptedOutAt: stringOrNull(row?.sms_opted_out_at),
          mobileVerifiedAt: stringOrNull(row?.mobile_verified_at),
        },
      };
    }
    if (typeof result === "string" && JOIN_ACK_CLAIM_REFUSALS.has(result)) {
      return { result } as WaitlistJoinAckSmsClaim;
    }
    logLedger("sms_join_ack_claim_failed", { shape: "unknown_result" });
    return { result: "unavailable" };
  } catch {
    logLedger("sms_join_ack_claim_failed", { shape: "threw" });
    return { result: "unavailable" };
  }
}

export type SmsSettleResult =
  | "settled"
  | "already_settled"
  | "not_found"
  | "not_claimed"
  | "invalid_input";

const SETTLE_RESULTS = new Set<string>([
  "settled",
  "already_settled",
  "not_found",
  "not_claimed",
  "invalid_input",
]);

export async function settleSmsMessage(
  admin: SupabaseClient,
  messageId: string,
  settle: SmsSettleOutcome,
): Promise<SmsSettleResult | null> {
  try {
    const { data, error } = await admin.rpc("settle_sms_message", {
      p_message_id: messageId,
      p_outcome: settle.outcome,
      p_provider_message_sid:
        settle.outcome === "accepted" ? settle.providerMessageSid : null,
      p_provider_error_code:
        settle.outcome === "refused" || settle.outcome === "unknown"
          ? (settle.providerErrorCode ?? null)
          : null,
      p_skip_reason: settle.outcome === "skipped" ? settle.skipReason : null,
    });
    if (error) {
      logLedger("sms_ledger_settle_failed", { outcome: settle.outcome, shape: "rpc_error" });
      return null;
    }
    if (typeof data === "string" && SETTLE_RESULTS.has(data)) {
      if (data !== "settled" && data !== "already_settled") {
        logLedger("sms_ledger_settle_refused", { outcome: settle.outcome, result: data });
      }
      return data as SmsSettleResult;
    }
    logLedger("sms_ledger_settle_failed", { outcome: settle.outcome, shape: "unknown_result" });
    return null;
  } catch {
    logLedger("sms_ledger_settle_failed", { outcome: settle.outcome, shape: "threw" });
    return null;
  }
}

export type SmsDeliveryStatusResult = {
  result:
    | "updated"
    | "stale"
    | "unknown_message"
    | "sid_mismatch"
    | "not_sent"
    | "invalid_input";
  studioId: string | null;
  purpose: SmsPurpose | null;
  appointmentId: string | null;
};

const STATUS_RESULTS = new Set<string>([
  "updated",
  "stale",
  "unknown_message",
  "sid_mismatch",
  "not_sent",
  "invalid_input",
]);
const PURPOSES = new Set<string>([
  "appointment_cancellation",
  "appointment_reschedule",
  "appointment_confirmation",
  "appointment_reminder_24h",
  "appointment_reminder_2h",
  "waitlist_invitation",
  "waitlist_join_acknowledgement",
]);

export async function recordSmsDeliveryStatus(
  admin: SupabaseClient,
  input: {
    messageId: string;
    providerMessageSid: string;
    status: ProviderDeliveryStatus;
    providerErrorCode: number | null;
  },
): Promise<SmsDeliveryStatusResult | null> {
  try {
    const { data, error } = await admin.rpc("record_sms_delivery_status", {
      p_message_id: input.messageId,
      p_provider_message_sid: input.providerMessageSid,
      p_status: input.status,
      p_provider_error_code: input.providerErrorCode,
    });
    if (error) {
      logLedger("sms_ledger_status_failed", { shape: "rpc_error" });
      return null;
    }
    const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null;
    const result = row?.result;
    if (typeof result !== "string" || !STATUS_RESULTS.has(result)) {
      logLedger("sms_ledger_status_failed", { shape: "unknown_result" });
      return null;
    }
    return {
      result: result as SmsDeliveryStatusResult["result"],
      studioId: isLedgerMessageId(row?.studio_id) ? (row?.studio_id as string) : null,
      purpose:
        typeof row?.purpose === "string" && PURPOSES.has(row.purpose)
          ? (row.purpose as SmsPurpose)
          : null,
      appointmentId: isLedgerMessageId(row?.appointment_id)
        ? (row?.appointment_id as string)
        : null,
    };
  } catch {
    logLedger("sms_ledger_status_failed", { shape: "threw" });
    return null;
  }
}
