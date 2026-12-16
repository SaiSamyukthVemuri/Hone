import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";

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

// AWAITING SAM'S COPY APPROVAL (HON-214). Ships off: the notice never mentions email. Turned on, the sentence is added
// only when the client's most recent email was delivered, so it never claims email reaches a client whose email fails.
export const EMAIL_SENTENCE_AWAITING_COPY_APPROVAL: { readonly approved: boolean; readonly text: string } = {
  approved: false,
  text: "This client gets email.",
};

export function smsDeliveryNoticeText(
  kind: SmsDeliveryFailure,
  input: { latestEmailDelivered: boolean; emailSentenceApproved?: boolean },
): string {
  const lead = kind === "us_carrier_blocked" ? "Text not delivered: US carrier blocked." : "Text not delivered.";
  const approved = input.emailSentenceApproved ?? EMAIL_SENTENCE_AWAITING_COPY_APPROVAL.approved;
  return approved && input.latestEmailDelivered ? `${lead} ${EMAIL_SENTENCE_AWAITING_COPY_APPROVAL.text}` : lead;
}

// Security: owner-only, and only once the email sentence is approved; until then it makes no call. The email ledger has
// no browser grant, so this reads it with the service role, scoped to the studio and to this client's appointments.
export async function readClientLatestEmailDelivered(input: {
  studioId: string;
  clientId: string;
  isOwner: boolean;
  emailSentenceApproved?: boolean;
}): Promise<boolean> {
  const approved = input.emailSentenceApproved ?? EMAIL_SENTENCE_AWAITING_COPY_APPROVAL.approved;
  if (!input.isOwner || !approved) return false;
  try {
    const { data, error } = await createAdminClient()
      .from("email_outbound_messages")
      .select("status, appointments!inner(client_id)")
      .eq("studio_id", input.studioId)
      .eq("appointments.client_id", input.clientId)
      .order("claimed_at", { ascending: false })
      .limit(1);
    if (error || !Array.isArray(data)) {
      log("latest_email");
      return false;
    }
    return (data as Array<{ status?: unknown }>)[0]?.status === "delivered";
  } catch {
    log("latest_email_threw");
    return false;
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
