import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import type { Studio } from "@/lib/types/database";
import { isLandlineDestination, isUsDestinationFromCanadianSender, isUsSmsNumber, type SmsSenderIdentity } from "./destination-block";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { PRIVACY_PUBLISHED_ON } from "@/lib/legal/policy-dates";
import { normalizePhoneForSms } from "./phone";
import { resolveStudioSmsSender } from "./studio-sender";

export type SmsDeliveryFailure = "landline" | "us_carrier_blocked" | "not_delivered" | "us_number_canadian_sender";

export const US_CARRIER_BLOCK_REASON = "twilio_30034";

// Constraint: nothing closes a failure, so the overview shows it as long as 0236 keeps a closed one.
export const FAILURE_SHOWN_DAYS = 14;

type RetainedFailure = { appointment_id?: unknown; last_reason?: unknown; claimed_at?: unknown };
type IncidentRow = {
  channel?: unknown;
  failure_class?: unknown;
  resolved_at?: unknown;
  retained_failed_appointments?: unknown;
};

function log(shape: string): void {
  console.error(JSON.stringify({ event: "sms_delivery_notice_read_failed", shape, timestamp: new Date().toISOString() }));
}

// Constraint: the texting release has its own policy day; a failure from before it is never shown.
function releasedAt(now: number): number {
  const at = Date.parse(`${PRIVACY_PUBLISHED_ON}T05:00:00Z`);
  return at <= now ? at : -Infinity;
}
const shownFrom = (now = Date.now()): number => Math.max(releasedAt(now), now - FAILURE_SHOWN_DAYS * 86_400_000);
const countsFrom = (item: RetainedFailure, from: number): boolean =>
  from === -Infinity || (typeof item.claimed_at === "string" && Date.parse(item.claimed_at) >= from);

function smsFailuresFromIncidents(incidents: unknown, from: number): Map<string, SmsDeliveryFailure> {
  const failures = new Map<string, SmsDeliveryFailure>();
  if (!Array.isArray(incidents)) return failures;
  for (const incident of incidents as IncidentRow[]) {
    if (incident.channel !== "sms" || incident.resolved_at != null) continue;
    if (incident.failure_class !== "undelivered" && incident.failure_class !== "failed") continue;
    const retained = Array.isArray(incident.retained_failed_appointments)
      ? (incident.retained_failed_appointments as RetainedFailure[])
      : [];
    for (const item of retained) {
      if (typeof item.appointment_id !== "string" || !countsFrom(item, from)) continue;
      const kind: SmsDeliveryFailure =
        item.last_reason === US_CARRIER_BLOCK_REASON ? "us_carrier_blocked" : "not_delivered";
      if (failures.get(item.appointment_id) !== "us_carrier_blocked") failures.set(item.appointment_id, kind);
    }
  }
  return failures;
}

// Security: owner-only. A non-owner never calls the read, and the read itself refuses anyone but the owner.
export async function readOwnerSmsDeliveryFailures(
  supabase: SupabaseClient,
  input: { studioId: string; isOwner: boolean },
): Promise<Map<string, SmsDeliveryFailure>> {
  if (!input.isOwner) return new Map();
  try {
    const { data, error } = await supabase.rpc("owner_delivery_incidents", { p_studio_id: input.studioId });
    if (error) {
      log("rpc_error");
      return new Map();
    }
    return smsFailuresFromIncidents(data, releasedAt(Date.now()));
  } catch {
    log("threw");
    return new Map();
  }
}

const NOTICE_LEAD: Record<SmsDeliveryFailure, string> = {
  landline: "Texts can't reach this client's number. It may be a landline. Add a mobile number to text them.",
  us_carrier_blocked: "Text not delivered: US carrier blocked.",
  not_delivered: "Text not delivered.",
  us_number_canadian_sender: "Texts don't go to US numbers from this studio's Canadian number.",
};

export const EMAIL_FAILING_WARNING = {
  enabled: true,
  text: "Email to this client has also failed recently. Check their email address, or contact them another way.",
} as const;

export function smsDeliveryNoticeText(
  kind: SmsDeliveryFailure,
  input: { emailFailing: boolean; warningEnabled?: boolean },
): string {
  const lead = NOTICE_LEAD[kind];
  const enabled = input.warningEnabled ?? EMAIL_FAILING_WARNING.enabled;
  return enabled && input.emailFailing ? `${lead} ${EMAIL_FAILING_WARNING.text}` : lead;
}

// Security: read through the owner's own session; owner_delivery_incidents refuses anyone else (42501).
export function emailFailedAppointmentIds(incidents: unknown, from = -Infinity): Set<string> {
  const ids = new Set<string>();
  if (!Array.isArray(incidents)) return ids;
  for (const incident of incidents as IncidentRow[]) {
    if (incident.channel !== "email" || incident.resolved_at != null) continue;
    const retained = Array.isArray(incident.retained_failed_appointments)
      ? (incident.retained_failed_appointments as RetainedFailure[])
      : [];
    for (const item of retained) if (typeof item.appointment_id === "string" && countsFrom(item, from)) ids.add(item.appointment_id);
  }
  return ids;
}

export async function readClientEmailFailing(input: {
  studioId: string;
  clientId: string;
  isOwner: boolean;
  warningEnabled?: boolean;
}): Promise<boolean> {
  const enabled = input.warningEnabled ?? EMAIL_FAILING_WARNING.enabled;
  if (!input.isOwner || !enabled) return false;
  try {
    const supabase = (await createClient()) as unknown as SupabaseClient;
    const { data, error } = await supabase.rpc("owner_delivery_incidents", { p_studio_id: input.studioId });
    if (error) {
      log("email_incidents");
      return false;
    }
    const failed = emailFailedAppointmentIds(data, shownFrom());
    if (failed.size === 0) return false;
    const appts = await supabase
      .from("appointments")
      .select("id")
      .in("id", [...failed])
      .eq("studio_id", input.studioId)
      .eq("client_id", input.clientId);
    if (appts.error || !Array.isArray(appts.data)) {
      log("email_client_appointments");
      return false;
    }
    return (appts.data as Array<{ id: unknown }>).some((row) => typeof row.id === "string" && failed.has(row.id));
  } catch {
    log("email_threw");
    return false;
  }
}

type SmsClient = { phone: string | null; sms_consent_at: string | null; sms_opted_out_at: string | null };
type SmsStudio = Pick<Studio, "send_confirmation_sms" | "send_24h_sms_reminders" | "send_2h_sms_reminders">;

// Constraint: finding the sender takes several reads, so it is asked only when the answer can matter.
export function mayNeedNoticeSender(client: SmsClient | null | undefined): boolean {
  if (!client?.sms_consent_at || client.sms_opted_out_at) return false;
  const phone = normalizePhoneForSms(client.phone);
  return phone !== null && isUsSmsNumber(phone);
}

export function usNumberSmsNotice(
  input: { studio: SmsStudio; client: SmsClient | null; isOwner: boolean; sender: SmsSenderIdentity | null },
): SmsDeliveryFailure | null {
  const { studio, client } = input;
  const studioTexts =
    studio.send_confirmation_sms === true || studio.send_24h_sms_reminders === true || studio.send_2h_sms_reminders === true;
  if (!input.isOwner || !studioTexts) return null;
  if (!client?.phone || !client.sms_consent_at || client.sms_opted_out_at) return null;
  if (!input.sender) return null;
  return isUsDestinationFromCanadianSender(client.phone, input.sender) ? "us_number_canadian_sender" : null;
}

// Security: owner only, one studio; the notice judges the sender that studio's texts actually leave from.
export async function readOwnerNoticeSender(studioId: string, isOwner: boolean): Promise<SmsSenderIdentity | null> {
  if (!isOwner) return null;
  try {
    const sender = await resolveStudioSmsSender(createAdminClient(), studioId);
    return sender.ok ? { messagingServiceSid: sender.messagingServiceSid, senderE164: sender.senderE164 } : null;
  } catch {
    log("sender_threw");
    return null;
  }
}

// Security: owner only. It asks about the number the client has now, so a new number ends the line.
export async function readLandlineNotice(input: { studioId: string; phone: string | null | undefined; isOwner: boolean }): Promise<"landline" | null> {
  if (!input.isOwner || !input.phone) return null;
  try {
    return (await isLandlineDestination(createAdminClient(), { studioId: input.studioId, to: input.phone })) ? "landline" : null;
  } catch {
    log("landline_threw");
    return null;
  }
}

export function worstSmsDeliveryFailure(
  failures: Map<string, SmsDeliveryFailure>,
  appointmentIds: readonly string[],
): SmsDeliveryFailure | null {
  let worst: SmsDeliveryFailure | null = null;
  for (const id of appointmentIds) {
    const kind = failures.get(id);
    if (kind === "us_carrier_blocked") return kind;
    if (kind) worst = kind;
  }
  return worst;
}

export type ClientDeliveryNotice = { sms: SmsDeliveryFailure | null; emailFailing: boolean };

// Constraint: one incidents read and at most one appointments read per client page.
export async function readClientDeliveryNotice(input: {
  studioId: string;
  clientId: string;
  isOwner: boolean;
  warningEnabled?: boolean;
}): Promise<ClientDeliveryNotice> {
  const none: ClientDeliveryNotice = { sms: null, emailFailing: false };
  if (!input.isOwner) return none;
  const warningEnabled = input.warningEnabled ?? EMAIL_FAILING_WARNING.enabled;
  try {
    const supabase = (await createClient()) as unknown as SupabaseClient;
    const { data, error } = await supabase.rpc("owner_delivery_incidents", { p_studio_id: input.studioId });
    if (error) {
      log("rpc_error");
      return none;
    }
    const from = shownFrom();
    const sms = smsFailuresFromIncidents(data, from);
    const email = warningEnabled ? emailFailedAppointmentIds(data, from) : new Set<string>();
    if (sms.size === 0 && email.size === 0) return none;
    const appts = await supabase
      .from("appointments")
      .select("id")
      .in("id", [...new Set([...sms.keys(), ...email])])
      .eq("studio_id", input.studioId)
      .eq("client_id", input.clientId);
    if (appts.error || !Array.isArray(appts.data)) {
      log("client_appointments");
      return none;
    }
    const ids = (appts.data as Array<{ id: unknown }>).flatMap((row) => (typeof row.id === "string" ? [row.id] : []));
    return { sms: worstSmsDeliveryFailure(sms, ids), emailFailing: ids.some((id) => email.has(id)) };
  } catch {
    log("client_appointments_threw");
    return none;
  }
}
