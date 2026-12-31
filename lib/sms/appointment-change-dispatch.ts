import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { localLongDate, localTimeString12h } from "@/lib/booking/tz";
import { changePhoneArgs, changePhoneClear, changeRoute, validDigest } from "./appointment-change-route";
import { noteProviderOptOut } from "./consent-ledger-store";
import {
  isLedgerMessageId, settleOutcomeForSend, settleSmsMessage, smsStatusCallbackUrl, type AppointmentChangePurpose,
} from "./delivery-ledger";
import { isSmsDestinationBlocked } from "./destination-block";
import { isSupportedSmsDestination } from "./phone";
import { withinSmsSendingHours } from "./reminder-quiet-hours";
import { smsDestinationScope } from "./studio-sender";
import { outboundSmsFence, sendSmsSafely, type SendSmsResult } from "./twilio";

export type AppointmentChangeOutcome = "idle" | "accepted" | "unknown" | "refused" | "skipped" | "retry" | "unavailable";
type Target = { studioId: string; appointmentId: string };
type Lease = Target & {
  state: "leased";
  purpose: AppointmentChangePurpose;
  leaseId: string;
  eventId: string;
  phone: string;
  timezone: string;
  startsAt: string;
  expiresAt: string;
  senderTag: string;
};

function validLease(data: unknown, target: Target | null): data is Lease {
  if (!data || typeof data !== "object" || Array.isArray(data)) return false;
  const r = data as Partial<Lease>;
  return r.state === "leased" && [r.studioId, r.appointmentId, r.eventId, r.leaseId].every(isLedgerMessageId) &&
    (!target || (target.studioId === r.studioId && target.appointmentId === r.appointmentId)) &&
    (r.purpose === "appointment_cancellation" || r.purpose === "appointment_reschedule") &&
    typeof r.phone === "string" && isSupportedSmsDestination(r.phone) && validDigest(r.senderTag) &&
    typeof r.timezone === "string" && r.timezone.length > 0 && typeof r.startsAt === "string" &&
    typeof r.expiresAt === "string" && Date.parse(r.startsAt) >= Date.parse(r.expiresAt);
}

function inWindow(row: Lease) {
  const now = Date.now();
  return now < Date.parse(row.expiresAt) && withinSmsSendingHours(row.timezone, now);
}

function buildText(row: Lease, name: string) {
  const start = new Date(row.startsAt);
  const moment = `${localLongDate(start, row.timezone)} at ${localTimeString12h(start, row.timezone)}`;
  const message = row.purpose === "appointment_cancellation"
    ? `Your appointment for ${moment} was cancelled.`
    : `Your appointment was rescheduled to ${moment}.`;
  return `${name}: ${message} Reply STOP to opt out or HELP for help.`;
}

async function finish(admin: SupabaseClient, row: Lease, outcome: AppointmentChangeOutcome, retry = false): Promise<AppointmentChangeOutcome> {
  try {
    const { data, error } = await admin.rpc("finish_appointment_change_sms", {
      p_event_id: row.eventId, p_lease_id: row.leaseId, p_retry: retry,
    });
    if (error === null && data === "closed") return outcome;
    if (error === null && data === "retry" && retry) return "retry";
  } catch {}
  return outcome === "accepted" || outcome === "unknown" ? outcome : "unavailable";
}

async function dispatch(admin: SupabaseClient, row: Lease): Promise<AppointmentChangeOutcome> {
  let authorized = false;
  try {
    const statusCallbackUrl = smsStatusCallbackUrl(row.leaseId);
    const phone = changePhoneArgs(row.phone);
    if (!phone || !statusCallbackUrl || !inWindow(row)) return finish(admin, row, "skipped");
    const route = await changeRoute(admin, row.studioId, row.phone, true);
    if (!route || route.tag !== row.senderTag) return finish(admin, row, "skipped");
    const { sender } = route;
    if (await isSmsDestinationBlocked(admin, { studioId: row.studioId, to: row.phone, senderE164: sender.senderE164 }) ||
        !await changePhoneClear(admin, row.phone, route)) return finish(admin, row, "skipped");
    if (!inWindow(row)) return finish(admin, row, "skipped");
    const beforeDispatch = async () => {
      if (!inWindow(row) || !await changePhoneClear(admin, row.phone, route)) return false;
      const current = await changeRoute(admin, row.studioId, row.phone);
      if (!current || current.tag !== row.senderTag || !inWindow(row)) return false;
      const { data, error } = await admin.rpc("authorize_appointment_change_sms", {
        p_event_id: row.eventId, p_lease_id: row.leaseId, ...phone, p_sender: sender.senderE164,
        p_sender_tag: route.tag, p_timezone: row.timezone,
      });
      authorized = error === null && data === true;
      return authorized && inWindow(row);
    };
    const result: SendSmsResult = await sendSmsSafely({
      purpose: row.purpose, to: row.phone, body: buildText(row, route.name), from: sender.senderE164,
      account: sender.account, messagingServiceSid: sender.messagingServiceSid,
      destinations: smsDestinationScope(sender), statusCallbackUrl, beforeDispatch,
    });
    if (authorized) {
      await noteProviderOptOut(admin, row.phone, result, sender.senderE164);
      const settlement = !result.ok && result.error === "sms_authorization_expired"
        ? { outcome: "skipped", skipReason: "quiet_hours" } as const
        : settleOutcomeForSend(result);
      const saved = await settleSmsMessage(admin, row.leaseId, settlement);
      if (saved !== "settled" && saved !== "already_settled") return "unknown";
    }
    if (result.ok) return finish(admin, row, "accepted");
    if (result.attempt === "ambiguous") return finish(admin, row, "unknown");
    if (result.attempt === "none") return finish(admin, row, "skipped");
    return finish(admin, row, "refused", result.retryable);
  } catch {
    // Security: a lost answer after handoff can never authorize another send.
    return finish(admin, row, authorized ? "unknown" : "unavailable", !authorized);
  }
}

export async function dispatchAppointmentChangeSms(
  admin: SupabaseClient, target: Target | null,
): Promise<AppointmentChangeOutcome> {
  if (target !== null && (!target || !isLedgerMessageId(target.studioId) || !isLedgerMessageId(target.appointmentId))) return "unavailable";
  if (!outboundSmsFence().allowed) return "skipped";
  try {
    const { data, error } = await admin.rpc("claim_appointment_change_sms", {
      p_studio_id: target?.studioId ?? null, p_appointment_id: target?.appointmentId ?? null,
    });
    if (error !== null) return "unavailable";
    if (data?.state === "idle") return "idle";
    if (data?.state === "skipped" || data?.state === "deferred") return "skipped";
    return validLease(data, target) ? await dispatch(admin, data) : "unavailable";
  } catch {
    return "unavailable";
  }
}
