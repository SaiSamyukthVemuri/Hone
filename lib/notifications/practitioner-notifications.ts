import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin-server";
import type { PractitionerNotificationEventType } from "@/lib/types/database";
import { dbErrorCode, thrownErrorClass } from "@/lib/logging/error-class";

const ALLOWED_EVENT_TYPES: ReadonlySet<PractitionerNotificationEventType> =
  new Set([
    "new_booking",
    "appointment_cancelled",
    "appointment_rescheduled",
    "intake_submitted",
    "card_added",
    "card_replaced",
    "waitlist_offer_declined",
    "waitlist_withdrawal_requested",
  ]);

export type RecordPractitionerNotificationInput = {
  studioId: string;
  practitionerId: string | null;
  eventType: PractitionerNotificationEventType;
  title: string;
  body: string | null;
  appointmentId: string | null;
  clientId: string | null;
  href: string | null;
  dedupeKey?: string | null;
};

async function writePractitionerNotification(
  input: RecordPractitionerNotificationInput,
): Promise<void> {
  try {
    const admin = createAdminClient();
    const { error } = await admin
      .from("practitioner_notifications")
      .insert({
        studio_id: input.studioId,
        practitioner_id: input.practitionerId,
        event_type: input.eventType,
        title: input.title,
        body: input.body,
        appointment_id: input.appointmentId,
        client_id: input.clientId,
        href: input.href,
        ...(input.dedupeKey ? { dedupe_key: input.dedupeKey } : {}),
      });
    if (error && input.dedupeKey && error.code === "23505") return;
    if (error) {
      logSilently({
        event: "practitioner_notification_insert_failed",
        code: dbErrorCode(error),
        event_type: input.eventType,
        studio_id: input.studioId,
        appointment_id: input.appointmentId,
      });
      fireAndForgetOpsAlert({
        severity: "warning",
        event: "practitioner_notification_insert_failed",
        message: `Practitioner notification insert failed for ${input.eventType}. The core mutation already committed.`,
        studioId: input.studioId,
        appointmentId: input.appointmentId,
        safeDetails: {
          event_type: input.eventType,
          code: error.code ?? null,
        },
      });
    }
  } catch (err) {
    logSilently({
      event: "practitioner_notification_insert_threw",
      err_class: thrownErrorClass(err),
      event_type: input.eventType,
      studio_id: input.studioId,
      appointment_id: input.appointmentId,
    });
    fireAndForgetOpsAlert({
      severity: "warning",
      event: "practitioner_notification_insert_threw",
      message: `Practitioner notification helper threw for ${input.eventType}. The core mutation already committed.`,
      studioId: input.studioId,
      appointmentId: input.appointmentId,
      safeDetails: {
        event_type: input.eventType,
        err_message: err instanceof Error ? err.message : String(err),
      },
    });
  }
}

function eventTypeAllowed(input: RecordPractitionerNotificationInput): boolean {
  if (!ALLOWED_EVENT_TYPES.has(input.eventType)) {
    logSilently({
      event: "practitioner_notification_invalid_event_type",
      input_event_type: input.eventType,
      studio_id: input.studioId,
    });
    fireAndForgetOpsAlert({
      severity: "warning",
      event: "practitioner_notification_invalid_event_type",
      message:
        "recordPractitionerNotification called with an unknown event type. The notification was not written.",
      studioId: input.studioId,
      appointmentId: input.appointmentId,
      safeDetails: { input_event_type: input.eventType },
    });
    return false;
  }
  return true;
}

export function recordPractitionerNotification(
  input: RecordPractitionerNotificationInput,
): void {
  if (!eventTypeAllowed(input)) return;
  void (async () => {
    await writePractitionerNotification(input);
  })();
}

export async function recordPractitionerNotificationAndWait(
  input: RecordPractitionerNotificationInput,
): Promise<void> {
  if (!eventTypeAllowed(input)) return;
  await writePractitionerNotification(input);
}

export type EnsurePractitionerNotificationInput = {
  studioId: string;
  practitionerId: string | null;
  eventType: PractitionerNotificationEventType;
  title: string;
  body: string | null;
  clientId: string | null;
  href: string | null;
  appointmentId?: string | null;
  dedupeKey: string;
};

export async function ensurePractitionerNotification(
  admin: SupabaseClient,
  input: EnsurePractitionerNotificationInput,
): Promise<{ deduped: boolean }> {
  if (!ALLOWED_EVENT_TYPES.has(input.eventType)) {
    throw new Error(
      `ensurePractitionerNotification: unknown event type ${input.eventType}`,
    );
  }
  const { error } = await admin.from("practitioner_notifications").insert({
    studio_id: input.studioId,
    practitioner_id: input.practitionerId,
    event_type: input.eventType,
    title: input.title,
    body: input.body,
    appointment_id: input.appointmentId ?? null,
    client_id: input.clientId,
    href: input.href,
    dedupe_key: input.dedupeKey,
  });
  if (error) {
    if (error.code === "23505") {
      const { data: existing, error: selErr } = await admin
        .from("practitioner_notifications")
        .select("id")
        .eq("studio_id", input.studioId)
        .eq("dedupe_key", input.dedupeKey)
        .maybeSingle();
      if (selErr) {
        throw new Error(
          `ensure_practitioner_notification_dedupe_check_failed:${dbErrorCode(selErr)}`,
        );
      }
      if (existing) {
        return { deduped: true };
      }
      throw new Error(
        `ensure_practitioner_notification_unexpected_unique_violation:${dbErrorCode(error)}`,
      );
    }
    throw new Error(
      `ensure_practitioner_notification_failed:${dbErrorCode(error)}`,
    );
  }
  return { deduped: false };
}

function logSilently(payload: Record<string, unknown>): void {
  try {
    console.error(
      JSON.stringify({
        ...payload,
        timestamp: new Date().toISOString(),
      }),
    );
  } catch {
    // best-effort
  }
}

type OpsAlertInput = {
  severity: "info" | "warning" | "critical";
  event: string;
  message: string;
  studioId: string | null;
  appointmentId: string | null;
  safeDetails: Record<string, unknown>;
};
function fireAndForgetOpsAlert(input: OpsAlertInput): void {
  void (async () => {
    try {
      const { recordOpsAlert } = await import("@/lib/ops/alerts");
      await recordOpsAlert({
        severity: input.severity,
        event: input.event,
        message: input.message,
        studioId: input.studioId,
        appointmentId: input.appointmentId,
        route: "lib/notifications/practitioner-notifications",
        safeDetails: input.safeDetails,
      });
    } catch {
      // recordOpsAlert never throws; this catch is unreachable.
    }
  })();
}
