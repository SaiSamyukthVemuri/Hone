import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { recordPractitionerNotificationAndWait } from "@/lib/notifications/practitioner-notifications";
import { dbErrorCode } from "@/lib/logging/error-class";
import { readClientNameFields } from "@/lib/notifications/client-name";
import { clientDisplayName } from "@/lib/clients/identity";
import { localTimeString12h } from "@/lib/booking/tz";
import { buildCancelledText } from "@/lib/notifications/notification-text";

import { CANCEL_RECIPIENT_KEY_PREFIX } from "@/lib/notifications/owner-only-events";

export const CANCEL_DEDUPE_PREFIX = CANCEL_RECIPIENT_KEY_PREFIX;

type Row = Record<string, unknown> | null;

async function readOne(admin: SupabaseClient, table: string, columns: string, id: string): Promise<Row> {
  try {
    const { data } = await admin.from(table).select(columns).eq("id", id).maybeSingle();
    return data && typeof data === "object" ? (data as unknown as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function readOwners(admin: SupabaseClient, studioId: string): Promise<{ ok: true; owners: Array<{ id: string }> } | { ok: false }> {
  try {
    const { data, error } = await admin
      .from("practitioners")
      .select("id")
      .eq("studio_id", studioId)
      .eq("active", true)
      .eq("role", "owner");
    if (error || !Array.isArray(data)) {
      logOwnerReadFailure(error ? dbErrorCode(error) : "no_rows_payload");
      return { ok: false };
    }
    return { ok: true, owners: data.filter((r): r is { id: string } => typeof r?.id === "string") };
  } catch {
    logOwnerReadFailure("threw");
    return { ok: false };
  }
}

function logOwnerReadFailure(code: string): void {
  try {
    console.error(JSON.stringify({ event: "cancel_bell_owner_read_failed", code, timestamp: new Date().toISOString() }));
  } catch {
    // best effort
  }
}

function occurrenceOf(v: unknown): string {
  const t = typeof v === "string" ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? String(t) : "na";
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

function dayLabel(d: Date, tz: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric" }).format(d);
}

export async function recordAppointmentCancelNotifications(
  admin: SupabaseClient,
  input: {
    appointmentId: string;
    studioId: string | null;
    reasonLabel: string | null;
    actorPractitionerId: string | null;
  },
): Promise<void> {
  try {
    const appt = await readOne(admin, "appointments", "studio_id, client_id, practitioner_id, starts_at, service_id, cancelled_at", input.appointmentId);
    const studioId = input.studioId ?? str(appt?.studio_id);
    if (!studioId) return;
    const clientId = str(appt?.client_id);
    const serviceId = str(appt?.service_id);
    const [client, service, studio, actor, owners] = await Promise.all([
      clientId ? readClientNameFields(admin, studioId, clientId).then((r) => r.fields).catch(() => null) : null,
      serviceId ? readOne(admin, "services", "name", serviceId) : null,
      readOne(admin, "studios", "timezone", studioId),
      input.actorPractitionerId ? readOne(admin, "practitioners", "display_name", input.actorPractitionerId) : null,
      readOwners(admin, studioId),
    ]);
    const clientName = client ? clientDisplayName(client) || null : null;
    const what = str(service?.name) ?? "an appointment";
    const tz = str(studio?.timezone);
    const startsAt = str(appt?.starts_at) ? new Date(str(appt?.starts_at) as string) : null;
    let when: { dayLabel: string; timeLabel: string } | null = null;
    if (tz && startsAt && !Number.isNaN(startsAt.getTime())) {
      try {
        when = { dayLabel: dayLabel(startsAt, tz), timeLabel: localTimeString12h(startsAt, tz) };
      } catch {
        when = null;
      }
    }
    const occurrence = occurrenceOf(appt?.cancelled_at);
    const { title, body } = buildCancelledText({
      byStaff: Boolean(input.actorPractitionerId),
      staffName: str(actor?.display_name),
      clientName,
      serviceName: what,
      when,
      reasonLabel: input.reasonLabel,
    });

    const base = {
      studioId,
      eventType: "appointment_cancelled" as const,
      title,
      body,
      appointmentId: input.appointmentId,
      clientId,
      href: `/calendar/${input.appointmentId}`,
    };
    if (!owners.ok) return;
    const recipients = owners.owners.filter((o) => o.id !== input.actorPractitionerId);
    if (recipients.length > 0) {
      await Promise.all(
        recipients.map((owner) =>
          recordPractitionerNotificationAndWait({ ...base, practitionerId: owner.id, dedupeKey: `${CANCEL_DEDUPE_PREFIX}${input.appointmentId}:${owner.id}:${occurrence}` }),
        ),
      );
      return;
    }
    if (!input.actorPractitionerId) {
      await recordPractitionerNotificationAndWait({ ...base, practitionerId: null, dedupeKey: `${CANCEL_DEDUPE_PREFIX}${input.appointmentId}:studio:${occurrence}` });
    }
  } catch {
    // The cancellation is already committed; the bell is best effort and must never surface.
  }
}
