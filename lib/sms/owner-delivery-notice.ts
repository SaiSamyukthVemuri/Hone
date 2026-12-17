import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import type { Studio } from "@/lib/types/database";
import { isUsDestinationFromCanadianSender, type SmsSenderIdentity } from "./destination-block";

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

type ScopedFailure = { appointment_id?: unknown; channel?: unknown; last_reason?: unknown };
type ScopedRead = { ok: true; rows: ScopedFailure[] } | { ok: false; missing: boolean };

function isMissingFunction(error: { code?: unknown } | null): boolean {
  return error?.code === "PGRST202" || error?.code === "42883";
}

// Security: owner_client_delivery_failures (0551) refuses anyone but the studio owner (42501), like 0236.
async function readScopedFailures(
  supabase: SupabaseClient,
  args: { p_studio_id: string; p_client_id: string; p_appointment_id?: string },
): Promise<ScopedRead> {
  const { data, error } = await supabase.rpc("owner_client_delivery_failures", args);
  if (error) return { ok: false, missing: isMissingFunction(error) };
  return { ok: true, rows: Array.isArray(data) ? (data as ScopedFailure[]) : [] };
}

function smsFailuresFromScoped(rows: ScopedFailure[]): Map<string, SmsDeliveryFailure> {
  const failures = new Map<string, SmsDeliveryFailure>();
  for (const row of rows) {
    if (row.channel !== "sms" || typeof row.appointment_id !== "string") continue;
    const kind: SmsDeliveryFailure = row.last_reason === US_CARRIER_BLOCK_REASON ? "us_carrier_blocked" : "not_delivered";
    if (failures.get(row.appointment_id) !== "us_carrier_blocked") failures.set(row.appointment_id, kind);
  }
  return failures;
}

const anyEmailFailure = (rows: ScopedFailure[]) => rows.some((row) => row.channel === "email");

function smsFailuresFromIncidents(incidents: unknown): Map<string, SmsDeliveryFailure> {
  const failures = new Map<string, SmsDeliveryFailure>();
  if (!Array.isArray(incidents)) return failures;
  for (const incident of incidents as IncidentRow[]) {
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
}

// Security: owner-only. A non-owner never calls the read, and the read itself refuses anyone but the owner.
export async function readOwnerSmsDeliveryFailures(
  supabase: SupabaseClient,
  input: { studioId: string; isOwner: boolean; scope?: { clientId: string; appointmentId: string } },
): Promise<Map<string, SmsDeliveryFailure>> {
  if (!input.isOwner) return new Map();
  try {
    if (input.scope) {
      const scoped = await readScopedFailures(supabase, {
        p_studio_id: input.studioId,
        p_client_id: input.scope.clientId,
        p_appointment_id: input.scope.appointmentId,
      });
      if (scoped.ok) return smsFailuresFromScoped(scoped.rows);
      if (!scoped.missing) {
        log("scoped_rpc_error");
        return new Map();
      }
    }
    const { data, error } = await supabase.rpc("owner_delivery_incidents", { p_studio_id: input.studioId });
    if (error) {
      log("rpc_error");
      return new Map();
    }
    return smsFailuresFromIncidents(data);
  } catch {
    log("threw");
    return new Map();
  }
}

const NOTICE_LEAD: Record<SmsDeliveryFailure, string> = {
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
    const scoped = await readScopedFailures(supabase, { p_studio_id: input.studioId, p_client_id: input.clientId });
    if (scoped.ok) return anyEmailFailure(scoped.rows);
    if (!scoped.missing) {
      log("email_scoped_rpc_error");
      return false;
    }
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

// Constraint: sender is the one this studio texts from, chosen by the caller; null (no sender) means no notice.
export function usNumberSmsNotice(input: {
  studio: SmsStudio;
  client: SmsClient | null;
  isOwner: boolean;
  sender: SmsSenderIdentity | null;
}): SmsDeliveryFailure | null {
  const { studio, client } = input;
  const studioTexts =
    studio.send_confirmation_sms === true || studio.send_24h_sms_reminders === true || studio.send_2h_sms_reminders === true;
  if (!input.isOwner || !studioTexts) return null;
  if (!client?.phone || !client.sms_consent_at || client.sms_opted_out_at || !input.sender) return null;
  return isUsDestinationFromCanadianSender(client.phone, input.sender) ? "us_number_canadian_sender" : null;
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

// Constraint: one scoped read per client page; before 0551, one incidents read and at most one appointments read.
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
    const scoped = await readScopedFailures(supabase, { p_studio_id: input.studioId, p_client_id: input.clientId });
    if (scoped.ok) {
      const failures = smsFailuresFromScoped(scoped.rows);
      return {
        sms: worstSmsDeliveryFailure(failures, [...failures.keys()]),
        emailFailing: warningEnabled && anyEmailFailure(scoped.rows),
      };
    }
    if (!scoped.missing) {
      log("scoped_rpc_error");
      return none;
    }
    const { data, error } = await supabase.rpc("owner_delivery_incidents", { p_studio_id: input.studioId });
    if (error) {
      log("rpc_error");
      return none;
    }
    const sms = smsFailuresFromIncidents(data);
    const email = warningEnabled ? emailFailedAppointmentIds(data) : new Set<string>();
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
