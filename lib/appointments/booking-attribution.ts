export type StaffRole = "owner" | "practitioner" | "receptionist";

export type AttributionAppointment = {
  id: string;
  created_at: string | null;
  created_by_practitioner_id: string | null;
  created_by_receptionist_id: string | null;
};

export type AttributionAuditEvent = {
  id?: string;
  appointment_id: string | null;
  action: string;
  actor_type: string;
  actor_practitioner_id: string | null;
  actor_receptionist_id: string | null;
  created_at: string;
  source: string | null;
  reason: string | null;
  original_appointment_id: string | null;
  actor_role?: string | null;
  actor_display_name?: string | null;
};

export type StaffDirectory = {
  practitioners: ReadonlyMap<string, { display_name: string | null; role: string; active: boolean }>;
  receptionists: ReadonlyMap<string, { display_name: string | null; active: boolean }> | null;
};

export type AttributionActor =
  | { kind: "you" }
  | { kind: "client" }
  | { kind: "staff"; name: string | null; role: StaffRole; former: boolean }
  | { kind: "unknown" };

export type AttributionChange = { verb: string; actor: AttributionActor; at: string };

export type AppointmentAttribution = {
  booked: { actor: AttributionActor; at: string | null };
  changes: AttributionChange[];
  storedNamesUnavailable?: true;
};

export type AttributionInput = {
  appointments: ReadonlyMap<string, AttributionAppointment>;
  events: readonly AttributionAuditEvent[];
  directory: StaffDirectory;
  viewerPractitionerId: string | null;
};

export const CLIENT_BOOKING_SOURCES: ReadonlySet<string> = new Set([
  "public_booking",
  "public_booking_card_required",
  "reschedule_link",
]);

export const RESCHEDULE_SOURCE = "reschedule_link";
export const MAX_RESCHEDULE_HOPS = 10;

const CHANGE_VERBS: Readonly<Record<string, string>> = {
  moved: "Rescheduled",
  moved_and_reassigned: "Rescheduled",
  reassigned: "Reassigned",
  cancelled: "Cancelled",
  marked_complete: "Marked complete",
  marked_no_show: "Marked no-show",
  outcome_reverted: "Outcome reverted",
  notes_corrected: "Notes updated",
  edited: "Updated",
};

const NOT_APPOINTMENT_CHANGES: ReadonlySet<string> = new Set(["created", "refund_failure_reviewed"]);

const UNKNOWN: AttributionActor = { kind: "unknown" };

type Snapshot = { role?: string | null; name?: string | null };

function staffActor(
  type: string,
  practitionerId: string | null,
  receptionistId: string | null,
  input: AttributionInput,
  snapshot: Snapshot = {},
): AttributionActor {
  const storedName = snapshot.name?.trim() || null;
  if (type === "practitioner") {
    if (!practitionerId) return UNKNOWN;
    if (practitionerId === input.viewerPractitionerId) return { kind: "you" };
    const row = input.directory.practitioners.get(practitionerId);
    if (!row) return UNKNOWN;
    const current: StaffRole = row.role === "owner" ? "owner" : "practitioner";
    const role: StaffRole = snapshot.role === "owner" || snapshot.role === "practitioner" ? snapshot.role : current;
    return { kind: "staff", name: storedName ?? (row.display_name?.trim() || null), role, former: !row.active };
  }
  if (type === "receptionist") {
    if (!receptionistId) return UNKNOWN;
    const names = input.directory.receptionists;
    if (names === null) return { kind: "staff", name: null, role: "receptionist", former: false };
    const row = names.get(receptionistId);
    if (!row) return UNKNOWN;
    return { kind: "staff", name: storedName ?? (row.display_name?.trim() || null), role: "receptionist", former: !row.active };
  }
  return UNKNOWN;
}

function eventActor(event: AttributionAuditEvent, input: AttributionInput): AttributionActor {
  if (event.actor_type === "client") return { kind: "client" };
  return staffActor(event.actor_type, event.actor_practitioner_id, event.actor_receptionist_id, input,
    { role: event.actor_role, name: event.actor_display_name });
}

function creationActor(
  appointment: AttributionAppointment,
  created: readonly AttributionAuditEvent[],
  input: AttributionInput,
): AttributionActor {
  const byPractitioner = appointment.created_by_practitioner_id;
  const byReceptionist = appointment.created_by_receptionist_id;
  if (byPractitioner && byReceptionist) return UNKNOWN;
  if (created.length === 0) {
    if (byPractitioner) return staffActor("practitioner", byPractitioner, null, input);
    if (byReceptionist) return staffActor("receptionist", null, byReceptionist, input);
    return UNKNOWN;
  }
  if (created.length > 1) return UNKNOWN;
  const [event] = created;
  if (event.actor_type === "client") {
    return !byPractitioner && !byReceptionist && event.source !== null && CLIENT_BOOKING_SOURCES.has(event.source)
      ? { kind: "client" }
      : UNKNOWN;
  }
  if (event.actor_type === "practitioner") {
    if (byReceptionist || (byPractitioner && byPractitioner !== event.actor_practitioner_id)) return UNKNOWN;
  } else if (event.actor_type === "receptionist") {
    if (byPractitioner || (byReceptionist && byReceptionist !== event.actor_receptionist_id)) return UNKNOWN;
  }
  return staffActor(event.actor_type, event.actor_practitioner_id, event.actor_receptionist_id, input,
    { role: event.actor_role, name: event.actor_display_name });
}

// Constraint: before 0171 a client reschedule's cancellation had reason 'rescheduled' and no source.
function isRescheduleCancellation(event: AttributionAuditEvent): boolean {
  if (event.action !== "cancelled" || event.reason !== "rescheduled") return false;
  return event.source === RESCHEDULE_SOURCE || (event.source === null && event.actor_type === "client");
}

function byTime(a: { at: string }, b: { at: string }) {
  return Date.parse(a.at) - Date.parse(b.at);
}

export function attributeAppointment(appointmentId: string, input: AttributionInput): AppointmentAttribution | null {
  if (!input.appointments.has(appointmentId)) return null;
  const eventsFor = new Map<string, AttributionAuditEvent[]>();
  for (const event of input.events) {
    if (!event.appointment_id) continue;
    const list = eventsFor.get(event.appointment_id);
    if (list) list.push(event);
    else eventsFor.set(event.appointment_id, [event]);
  }

  const changes: AttributionChange[] = [];
  const seen = new Set<string>();
  let currentId: string | null = appointmentId;
  let booked: AppointmentAttribution["booked"] = { actor: UNKNOWN, at: null };

  for (let hop = 0; currentId !== null && hop <= MAX_RESCHEDULE_HOPS; hop += 1) {
    if (seen.has(currentId)) {
      booked = { actor: UNKNOWN, at: null };
      break;
    }
    seen.add(currentId);
    const appointment = input.appointments.get(currentId);
    const events: AttributionAuditEvent[] = eventsFor.get(currentId) ?? [];
    for (const event of events) {
      if (NOT_APPOINTMENT_CHANGES.has(event.action)) continue;
      const rescheduled = isRescheduleCancellation(event);
      if (rescheduled && hop > 0) continue;
      const verb = rescheduled ? "Rescheduled" : CHANGE_VERBS[event.action] ?? "Updated";
      changes.push({ verb, actor: eventActor(event, input), at: event.created_at });
    }
    const created = events.filter((event) => event.action === "created");
    const viaReschedule = created.length === 1 && created[0].actor_type === "client"
      && created[0].source === RESCHEDULE_SOURCE ? created[0] : null;
    if (viaReschedule) {
      changes.push({ verb: "Rescheduled", actor: { kind: "client" }, at: viaReschedule.created_at });
      currentId = viaReschedule.original_appointment_id;
      booked = { actor: UNKNOWN, at: null };
      if (!currentId || !input.appointments.has(currentId)) break;
      continue;
    }
    booked = appointment
      ? { actor: creationActor(appointment, created, input), at: appointment.created_at ?? created[0]?.created_at ?? null }
      : { actor: UNKNOWN, at: null };
    break;
  }

  return { booked, changes: changes.sort(byTime) };
}

const ROLE_LABEL: Readonly<Record<StaffRole, string>> = {
  owner: "Owner",
  practitioner: "Practitioner",
  receptionist: "Receptionist",
};

export function actorLabel(actor: AttributionActor): string {
  switch (actor.kind) {
    case "you":
      return "you";
    case "client":
      return "client";
    case "unknown":
      return "Unknown";
    case "staff": {
      if (!actor.name) return `a ${actor.former ? "former " : ""}${actor.role}`;
      const role = ROLE_LABEL[actor.role];
      return `${actor.name} · ${actor.former ? `Former ${role.toLowerCase()}` : role}`;
    }
  }
}

export type AttributionSummary = {
  booked: string;
  changes: string[];
  latestChange: string | null;
};

export function attributionSummary(attribution: AppointmentAttribution): AttributionSummary {
  const changes = attribution.changes.map((change) => `${change.verb} by ${actorLabel(change.actor)}`);
  return {
    booked: `Booked by ${actorLabel(attribution.booked.actor)}`,
    changes,
    latestChange: changes.at(-1) ?? null,
  };
}
