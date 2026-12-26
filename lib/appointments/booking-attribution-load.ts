import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { chunkIds, readInChunks, ROW_CAP } from "@/lib/dashboard/in-chunks";
import {
  attributeAppointment,
  MAX_RESCHEDULE_HOPS,
  RESCHEDULE_SOURCE,
  type AppointmentAttribution,
  type AttributionAppointment,
  type AttributionAuditEvent,
  type StaffDirectory,
} from "./booking-attribution";

// Security: never select audit `details` whole; on a public booking it holds the client's email and notes.
export const ATTRIBUTION_AUDIT_SELECT =
  "id, appointment_id, action, actor_type, actor_role, actor_practitioner_id, actor_receptionist_id, created_at, source:details->>source, reason:details->>reason, original_appointment_id:details->>original_appointment_id";
export const ATTRIBUTION_APPOINTMENT_SELECT =
  "id, created_at, created_by_practitioner_id, created_by_receptionist_id";

type Db = Pick<SupabaseClient, "from" | "rpc">;

const NAME_READ_LIMIT = 500;

async function readStoredNames(db: Db, studioId: string, appointmentIds: readonly string[]): Promise<Map<string, string> | null> {
  const names = new Map<string, string>();
  for (const chunk of chunkIds(appointmentIds, NAME_READ_LIMIT)) {
    for (let from = 0; ; from += ROW_CAP) {
      const { data, error } = await db
        .rpc("appointment_audit_actor_names", { p_studio_id: studioId, p_appointment_ids: chunk })
        .order("audit_id")
        .range(from, from + ROW_CAP - 1);
      if (error) return null;
      const rows = (data ?? []) as Array<{ audit_id: string; actor_display_name: string | null }>;
      for (const row of rows) if (row.actor_display_name) names.set(row.audit_id, row.actor_display_name);
      if (rows.length < ROW_CAP) break;
    }
  }
  return names;
}

export type AttributionViewer = { practitionerId: string; role: string | null };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function readDirectory(db: Db, studioId: string, viewer: AttributionViewer): Promise<StaffDirectory | null> {
  const practitioners = await db.from("practitioners").select("id, display_name, role, active").eq("studio_id", studioId);
  if (practitioners.error) return null;
  let receptionists: StaffDirectory["receptionists"] = null;
  // Security: receptionist names are owner-only under RLS; other viewers get the role, never a widened read.
  if (viewer.role === "owner") {
    const read = await db.from("studio_receptionists").select("id, display_name, active").eq("studio_id", studioId);
    if (read.error) return null;
    receptionists = new Map(((read.data ?? []) as Array<{ id: string; display_name: string | null; active: boolean }>)
      .map((row) => [row.id, { display_name: row.display_name, active: row.active }]));
  }
  return {
    practitioners: new Map(((practitioners.data ?? []) as Array<{ id: string; display_name: string | null; role: string; active: boolean }>)
      .map((row) => [row.id, { display_name: row.display_name, role: row.role, active: row.active }])),
    receptionists,
  };
}

export async function loadBookingAttribution(
  db: Db,
  scope: { studioId: string; appointmentIds: readonly string[]; viewer: AttributionViewer },
): Promise<Map<string, AppointmentAttribution> | null> {
  const wanted = [...new Set(scope.appointmentIds)];
  const result = new Map<string, AppointmentAttribution>();
  if (wanted.length === 0) return result;
  try {
    const appointments = new Map<string, AttributionAppointment>();
    const events: AttributionAuditEvent[] = [];
    const loaded = new Set<string>();
    let pending = wanted;
    for (let hop = 0; pending.length > 0 && hop <= MAX_RESCHEDULE_HOPS; hop += 1) {
      const [appointmentRows, auditRows] = await Promise.all([
        readInChunks<AttributionAppointment>(pending, (chunk) => db.from("appointments")
          .select(ATTRIBUTION_APPOINTMENT_SELECT).eq("studio_id", scope.studioId).in("id", chunk)),
        readInChunks<AttributionAuditEvent>(pending, (chunk) => db.from("appointment_audit")
          .select(ATTRIBUTION_AUDIT_SELECT).eq("studio_id", scope.studioId).in("appointment_id", chunk)),
      ]);
      if (!appointmentRows.ok || !auditRows.ok) return null;
      for (const id of pending) loaded.add(id);
      for (const row of appointmentRows.rows) appointments.set(row.id, row);
      events.push(...auditRows.rows);
      pending = [...new Set(auditRows.rows.flatMap((row) =>
        row.action === "created" && row.actor_type === "client" && row.source === RESCHEDULE_SOURCE
          && row.original_appointment_id && UUID.test(row.original_appointment_id)
          && !loaded.has(row.original_appointment_id) ? [row.original_appointment_id] : []))];
    }
    const referencesOtherStaff = (practitionerId: string | null, receptionistId: string | null) =>
      receptionistId !== null || (practitionerId !== null && practitionerId !== scope.viewer.practitionerId);
    const needsDirectory = [...appointments.values()].some((row) =>
      referencesOtherStaff(row.created_by_practitioner_id, row.created_by_receptionist_id))
      || events.some((row) => referencesOtherStaff(row.actor_practitioner_id, row.actor_receptionist_id));
    const directoryRead: Promise<StaffDirectory | null> = needsDirectory
      ? readDirectory(db, scope.studioId, scope.viewer)
      : Promise.resolve({ practitioners: new Map(), receptionists: scope.viewer.role === "owner" ? new Map() : null });
    const [directory, storedNames] = await Promise.all([
      directoryRead,
      readStoredNames(db, scope.studioId, [...loaded]),
    ]);
    if (!directory) return null;
    const named = events.map((event) => ({ ...event, actor_display_name: event.id ? storedNames?.get(event.id) ?? null : null }));
    const input = { appointments, events: named, directory, viewerPractitionerId: scope.viewer.practitionerId };
    for (const id of wanted) {
      const attribution = attributeAppointment(id, input);
      if (attribution) result.set(id, storedNames ? attribution : { ...attribution, storedNamesUnavailable: true });
    }
    return result;
  } catch {
    return null;
  }
}
