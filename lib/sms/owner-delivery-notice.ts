import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import type { Studio } from "@/lib/types/database";
import { isUsDestinationFromCanadianSender } from "./destination-block";

export type SmsDeliveryFailure = "us_carrier_blocked" | "not_delivered" | "us_number_canadian_sender";

export const US_CARRIER_BLOCK_REASON = "twilio_30034";

type RetainedFailure = { appointment_id?: unknown; last_reason?: unknown };
type IncidentRow = {
  channel?: unknown;
  failure_class?: unknown;
  resolved_at?: unknown;
  retained_failed_appointments?: unknown;
};

function log(shape: string): void {
  console.error(JSON.stringify({ event: "sms_delivery_notice_read_failed", shape, timestamp: new Date().toISOString() }));
}

// Security: owner-only. A non-owner never calls the read, and the read itself refuses anyone but the owner.
export async function readOwnerSmsDeliveryFailures(
  supabase: SupabaseClient,
  input: { studioId: string; isOwner: boolean },
): Promise<Map<string, SmsDeliveryFailure>> {
  const failures = new Map<string, SmsDeliveryFailure>();
  if (!input.isOwner) return failures;
  try {
    const { data, error } = await supabase.rpc("owner_delivery_incidents", { p_studio_id: input.studioId });
    if (error) {
      log("rpc_error");
      return failures;
    }
    if (!Array.isArray(data)) return failures;
    for (const incident of data as IncidentRow[]) {
      if (incident.channel !== "sms" || incident.resolved_at != null) continue;
      if (incident.failure_class !== "undelivered" && incident.failure_class !== "failed") continue;
      const retained = Array.isArray(incident.retained_failed_appointments)
        ? (incident.retained_failed_appointments as RetainedFailure[])
        : [];
      for (const item of retained) {
        if (typeof item.appointment_id !== "string") continue;
        const kind: SmsDeliveryFailure =
          item.last_reason === US_CARRIER_BLOCK_REASON ? "us_carrier_blocked" : "not_delivered";
        if (failures.get(item.appointment_id) !== "us_carrier_blocked") failures.set(item.appointment_id, kind);
      }
    }
    return failures;
  } catch {
    log("threw");
    return failures;
  }
}

const NOTICE_LEAD: Record<SmsDeliveryFailure, string> = {
  us_carrier_blocked: "Text not delivered: US carrier blocked.",
  not_delivered: "Text not delivered.",
  us_number_canadian_sender: "Texts don't go to US numbers from this studio's Canadian number.",
};

// HON-214 (Sam, 16 Dec): the notice never says the client gets email. It adds a warning only when an open email delivery
// incident still holds a failed email for one of this client's appointments. Exact copy awaits Sam's review on the PR.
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

// The appointments an OPEN email incident still holds a failed email for. Owner session only: owner_delivery_incidents
// refuses anyone else (42501), so no service-role read is needed.
export function emailFailedAppointmentIds(incidents: unknown): Set<string> {
  const ids = new Set<string>();
  if (!Array.isArray(incidents)) return ids;
  for (const incident of incidents as IncidentRow[]) {
    if (incident.channel !== "email" || incident.resolved_at != null) continue;
    const retained = Array.isArray(incident.retained_failed_appointments)
      ? (incident.retained_failed_appointments as RetainedFailure[])
      : [];
    for (const item of retained) if (typeof item.appointment_id === "string") ids.add(item.appointment_id);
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
    const failed = emailFailedAppointmentIds(data);
    if (failed.size === 0) return false;
    const appts = await supabase
      .from("appointments")
      .select("id")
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

export function usNumberSmsNotice(
  input: { studio: SmsStudio; client: SmsClient | null; isOwner: boolean },
  env: NodeJS.ProcessEnv = process.env,
): SmsDeliveryFailure | null {
  const { studio, client } = input;
  const studioTexts =
    studio.send_confirmation_sms === true || studio.send_24h_sms_reminders === true || studio.send_2h_sms_reminders === true;
  if (!input.isOwner || !studioTexts) return null;
  if (!client?.phone || !client.sms_consent_at || client.sms_opted_out_at) return null;
  return isUsDestinationFromCanadianSender(client.phone, env) ? "us_number_canadian_sender" : null;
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

export async function readClientSmsDeliveryFailure(input: {
  studioId: string;
  clientId: string;
  isOwner: boolean;
}): Promise<SmsDeliveryFailure | null> {
  if (!input.isOwner) return null;
  try {
    const supabase = (await createClient()) as unknown as SupabaseClient;
    const failures = await readOwnerSmsDeliveryFailures(supabase, input);
    if (failures.size === 0) return null;
    const { data, error } = await supabase
      .from("appointments")
      .select("id")
      .eq("studio_id", input.studioId)
      .eq("client_id", input.clientId);
    if (error || !Array.isArray(data)) {
      log("client_appointments");
      return null;
    }
    return worstSmsDeliveryFailure(
      failures,
      (data as Array<{ id: unknown }>).flatMap((row) => (typeof row.id === "string" ? [row.id] : [])),
    );
  } catch {
    log("client_appointments_threw");
    return null;
  }
}
