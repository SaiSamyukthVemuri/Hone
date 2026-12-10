import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";

export type SmsDeliveryFailure = "us_carrier_blocked" | "not_delivered";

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

export function smsDeliveryNoticeText(kind: SmsDeliveryFailure, clientHasEmail: boolean): string {
  const lead = kind === "us_carrier_blocked" ? "Text not delivered: US carrier blocked." : "Text not delivered.";
  const email = clientHasEmail ? "This client gets email." : "Add an email so this client gets reminders.";
  return `${lead} ${email}`;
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
      .eq("client_id", input.clientId)
      .in("id", [...failures.keys()]);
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
