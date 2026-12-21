import { describe, expect, it } from "vitest";
import {
  actorLabel,
  attributeAppointment,
  attributionSummary,
  type AttributionAppointment,
  type AttributionAuditEvent,
  type StaffDirectory,
} from "@/lib/appointments/booking-attribution";

const OWNER = "p-owner";
const EMMA = "p-emma";
const LEFT = "p-left";
const SARAH = "r-sarah";

function directory(overrides: Partial<StaffDirectory> = {}): StaffDirectory {
  return {
    practitioners: new Map([
      [OWNER, { display_name: "Alex Example", role: "owner", active: true }],
      [EMMA, { display_name: "Emma Sample", role: "practitioner", active: true }],
      [LEFT, { display_name: "Robin Former", role: "practitioner", active: false }],
    ]),
    receptionists: new Map([[SARAH, { display_name: "Sarah Desk", active: true }]]),
    ...overrides,
  };
}

function appt(id: string, extra: Partial<AttributionAppointment> = {}): AttributionAppointment {
  return {
    id,
    created_at: "2026-11-01T10:00:00Z",
    created_by_practitioner_id: null,
    created_by_receptionist_id: null,
    ...extra,
  };
}

function ev(appointment_id: string, action: string, extra: Partial<AttributionAuditEvent> = {}): AttributionAuditEvent {
  return {
    appointment_id,
    action,
    actor_type: "practitioner",
    actor_practitioner_id: null,
    actor_receptionist_id: null,
    created_at: "2026-11-01T10:00:00Z",
    source: null,
    reason: null,
    original_appointment_id: null,
    actor_role: null,
    actor_display_name: null,
    ...extra,
  };
}

function attribute(
  target: string,
  appointments: AttributionAppointment[],
  events: AttributionAuditEvent[],
  opts: { viewer?: string; dir?: StaffDirectory } = {},
) {
  return attributeAppointment(target, {
    appointments: new Map(appointments.map((a) => [a.id, a])),
    events,
    directory: opts.dir ?? directory(),
    viewerPractitionerId: opts.viewer ?? OWNER,
  });
}

describe("booking credit", () => {
  it("credits the signed-in practitioner as 'you'", () => {
    const a = attribute("a1", [appt("a1", { created_by_practitioner_id: OWNER })],
      [ev("a1", "created", { actor_practitioner_id: OWNER, source: "internal_booking_command_v2" })]);
    expect(actorLabel(a!.booked.actor)).toBe("you");
    expect(attributionSummary(a!).booked).toBe("Booked by you");
  });

  it("names another practitioner with their role", () => {
    const a = attribute("a1", [appt("a1", { created_by_practitioner_id: EMMA })],
      [ev("a1", "created", { actor_practitioner_id: EMMA })]);
    expect(attributionSummary(a!).booked).toBe("Booked by Emma Sample · Practitioner");
  });

  it("'you' is relative to the viewer", () => {
    const a = attribute("a1", [appt("a1", { created_by_practitioner_id: EMMA })],
      [ev("a1", "created", { actor_practitioner_id: EMMA })], { viewer: EMMA });
    expect(attributionSummary(a!).booked).toBe("Booked by you");
  });

  it("credits a client only from a client audit row with a known client source", () => {
    const a = attribute("a1", [appt("a1")], [ev("a1", "created", { actor_type: "client", source: "public_booking" })]);
    expect(attributionSummary(a!).booked).toBe("Booked by client");
  });

  it("a missing staff id is NEVER read as client: no audit row is Unknown", () => {
    const a = attribute("a1", [appt("a1")], []);
    expect(a!.booked.actor).toEqual({ kind: "unknown" });
    expect(attributionSummary(a!).booked).toBe("Booked by Unknown");
  });

  it("a client row with an unlisted source is Unknown", () => {
    const a = attribute("a1", [appt("a1")], [ev("a1", "created", { actor_type: "client", source: "something_else" })]);
    expect(a!.booked.actor).toEqual({ kind: "unknown" });
  });

  it("a client row on an appointment that carries a staff creator is Unknown", () => {
    const a = attribute("a1", [appt("a1", { created_by_practitioner_id: EMMA })],
      [ev("a1", "created", { actor_type: "client", source: "public_booking" })]);
    expect(a!.booked.actor).toEqual({ kind: "unknown" });
  });

  it("two created rows are ambiguous: Unknown", () => {
    const a = attribute("a1", [appt("a1")], [
      ev("a1", "created", { actor_practitioner_id: EMMA }),
      ev("a1", "created", { actor_practitioner_id: OWNER }),
    ]);
    expect(a!.booked.actor).toEqual({ kind: "unknown" });
  });

  it("a practitioner row without a resolvable actor is Unknown", () => {
    const a = attribute("a1", [appt("a1")], [ev("a1", "created", { actor_practitioner_id: null })]);
    expect(a!.booked.actor).toEqual({ kind: "unknown" });
    const b = attribute("a1", [appt("a1")], [ev("a1", "created", { actor_practitioner_id: "p-nobody" })]);
    expect(b!.booked.actor).toEqual({ kind: "unknown" });
  });

  it("an audit actor that disagrees with the creator column is Unknown", () => {
    const a = attribute("a1", [appt("a1", { created_by_practitioner_id: OWNER })],
      [ev("a1", "created", { actor_practitioner_id: EMMA })]);
    expect(a!.booked.actor).toEqual({ kind: "unknown" });
  });

  it("a system actor is Unknown", () => {
    const a = attribute("a1", [appt("a1")], [ev("a1", "created", { actor_type: "system" })]);
    expect(a!.booked.actor).toEqual({ kind: "unknown" });
  });

  it("uses the creator column when no audit row survives", () => {
    const a = attribute("a1", [appt("a1", { created_by_receptionist_id: SARAH })], []);
    expect(attributionSummary(a!).booked).toBe("Booked by Sarah Desk · Receptionist");
  });

  it("credits a receptionist by name for a viewer who may read receptionists", () => {
    const a = attribute("a1", [appt("a1", { created_by_receptionist_id: SARAH })],
      [ev("a1", "created", { actor_type: "receptionist", actor_receptionist_id: SARAH, source: "receptionist_booking_command" })]);
    expect(attributionSummary(a!).booked).toBe("Booked by Sarah Desk · Receptionist");
  });

  it("hides the receptionist's name from a viewer who may not read it", () => {
    const a = attribute("a1", [appt("a1", { created_by_receptionist_id: SARAH })],
      [ev("a1", "created", { actor_type: "receptionist", actor_receptionist_id: SARAH })],
      { viewer: EMMA, dir: directory({ receptionists: null }) });
    expect(attributionSummary(a!).booked).toBe("Booked by a receptionist");
  });

  it("keeps credit for staff who have left, marked as former", () => {
    const a = attribute("a1", [appt("a1", { created_by_practitioner_id: LEFT })],
      [ev("a1", "created", { actor_practitioner_id: LEFT })]);
    expect(attributionSummary(a!).booked).toBe("Booked by Robin Former · Former practitioner");
    const dir = directory();
    dir.receptionists = new Map([[SARAH, { display_name: "Sarah Desk", active: false }]]);
    const b = attribute("a1", [appt("a1", { created_by_receptionist_id: SARAH })],
      [ev("a1", "created", { actor_type: "receptionist", actor_receptionist_id: SARAH })], { dir });
    expect(attributionSummary(b!).booked).toBe("Booked by Sarah Desk · Former receptionist");
  });

  it("never renders an internal id, even for a blank name", () => {
    const dir = directory();
    dir.practitioners = new Map([[EMMA, { display_name: "  ", role: "practitioner", active: true }]]);
    const a = attribute("a1", [appt("a1", { created_by_practitioner_id: EMMA })],
      [ev("a1", "created", { actor_practitioner_id: EMMA })], { dir });
    const text = attributionSummary(a!).booked;
    expect(text).toBe("Booked by a practitioner");
    expect(text).not.toContain(EMMA);
  });

  it("the booking time is the appointment's created_at", () => {
    const a = attribute("a1", [appt("a1", { created_at: "2026-10-02T09:30:00Z", created_by_practitioner_id: EMMA })],
      [ev("a1", "created", { actor_practitioner_id: EMMA, created_at: "2026-10-02T09:30:00Z" })]);
    expect(a!.booked.at).toBe("2026-10-02T09:30:00Z");
  });

  it("returns null for an appointment that was not loaded", () => {
    expect(attribute("missing", [], [])).toBeNull();
  });
});

describe("later changes are credited separately", () => {
  it("maps staff moves, cancellations and outcomes in order", () => {
    const a = attribute("a1", [appt("a1", { created_by_practitioner_id: OWNER })], [
      ev("a1", "marked_no_show", { actor_practitioner_id: EMMA, created_at: "2026-11-05T10:00:00Z" }),
      ev("a1", "created", { actor_practitioner_id: OWNER }),
      ev("a1", "moved", { actor_type: "receptionist", actor_receptionist_id: SARAH, created_at: "2026-11-02T10:00:00Z" }),
      ev("a1", "reassigned", { actor_practitioner_id: OWNER, created_at: "2026-11-03T10:00:00Z" }),
      ev("a1", "cancelled", { actor_type: "client", source: "public_token", created_at: "2026-11-04T10:00:00Z" }),
    ]);
    const s = attributionSummary(a!);
    expect(s.booked).toBe("Booked by you");
    expect(s.changes).toEqual([
      "Rescheduled by Sarah Desk · Receptionist",
      "Reassigned by you",
      "Cancelled by client",
      "Marked no-show by Emma Sample · Practitioner",
    ]);
    expect(s.latestChange).toBe("Marked no-show by Emma Sample · Practitioner");
  });

  it("an appointment edit (HON-302 'edited') reads as 'Updated by'", () => {
    const a = attribute("a1", [appt("a1", { created_by_practitioner_id: OWNER })], [
      ev("a1", "created", { actor_practitioner_id: OWNER }),
      ev("a1", "edited", { actor_practitioner_id: OWNER, created_at: "2026-11-02T10:00:00Z" }),
    ]);
    expect(attributionSummary(a!).changes).toEqual(["Updated by you"]);
  });

  it("an unlisted future action reads as 'Updated by'", () => {
    const a = attribute("a1", [appt("a1", { created_by_practitioner_id: OWNER })], [
      ev("a1", "created", { actor_practitioner_id: OWNER }),
      ev("a1", "updated", { actor_practitioner_id: EMMA, created_at: "2026-11-02T10:00:00Z" }),
    ]);
    expect(attributionSummary(a!).changes).toEqual(["Updated by Emma Sample · Practitioner"]);
  });

  it("a change whose actor cannot be established reads 'by Unknown', never client", () => {
    const a = attribute("a1", [appt("a1", { created_by_practitioner_id: OWNER })], [
      ev("a1", "created", { actor_practitioner_id: OWNER }),
      ev("a1", "moved", { actor_practitioner_id: null, created_at: "2026-11-02T10:00:00Z" }),
    ]);
    expect(attributionSummary(a!).changes).toEqual(["Rescheduled by Unknown"]);
  });

  it("leaves payment reviews out of the appointment history", () => {
    const a = attribute("a1", [appt("a1", { created_by_practitioner_id: OWNER })], [
      ev("a1", "created", { actor_practitioner_id: OWNER }),
      ev("a1", "refund_failure_reviewed", { actor_practitioner_id: OWNER, created_at: "2026-11-02T10:00:00Z" }),
    ]);
    expect(attributionSummary(a!).changes).toEqual([]);
    expect(attributionSummary(a!).latestChange).toBeNull();
  });
});

describe("client reschedule chains", () => {
  const original = appt("a0", { created_at: "2026-10-01T08:00:00Z", created_by_practitioner_id: EMMA });
  const successor = appt("a1", { created_at: "2026-10-20T12:00:00Z" });
  const chain = [
    ev("a0", "created", { actor_practitioner_id: EMMA, created_at: "2026-10-01T08:00:00Z" }),
    ev("a0", "cancelled", { actor_type: "client", source: "reschedule_link", reason: "rescheduled", created_at: "2026-10-20T12:00:00Z" }),
    ev("a1", "created", { actor_type: "client", source: "reschedule_link", original_appointment_id: "a0", created_at: "2026-10-20T12:00:00Z" }),
  ];

  it("keeps the original booker and booking time, and shows the reschedule separately", () => {
    const a = attribute("a1", [original, successor], chain);
    const s = attributionSummary(a!);
    expect(s.booked).toBe("Booked by Emma Sample · Practitioner");
    expect(a!.booked.at).toBe("2026-10-01T08:00:00Z");
    expect(s.changes).toEqual(["Rescheduled by client"]);
  });

  it("the replaced appointment says it was rescheduled, not cancelled", () => {
    const a = attribute("a0", [original, successor], chain);
    expect(attributionSummary(a!).changes).toEqual(["Rescheduled by client"]);
  });

  it("a reschedule recorded before 0171 (reason 'rescheduled', no source; 0091's writer) is still a reschedule, not a cancellation", () => {
    const legacy = [chain[0], ev("a0", "cancelled", { actor_type: "client", source: null, reason: "rescheduled", created_at: "2026-10-20T12:00:00Z" }), chain[2]];
    expect(attributionSummary(attribute("a1", [original, successor], legacy)!).changes).toEqual(["Rescheduled by client"]);
    expect(attributionSummary(attribute("a0", [original, successor], legacy)!).changes).toEqual(["Rescheduled by client"]);
  });

  it("a staff cancellation with reason 'rescheduled' and no source stays a cancellation", () => {
    const staff = [chain[0], ev("a0", "cancelled", { actor_practitioner_id: EMMA, source: null, reason: "rescheduled", created_at: "2026-10-20T12:00:00Z" })];
    expect(attributionSummary(attribute("a0", [original], staff)!).changes[0]).toMatch(/^Cancelled/);
  });

  it("a broken chain is Unknown for the booker but still shows the reschedule", () => {
    const a = attribute("a1", [successor], chain.slice(2));
    const s = attributionSummary(a!);
    expect(a!.booked.actor).toEqual({ kind: "unknown" });
    expect(a!.booked.at).toBeNull();
    expect(s.changes).toEqual(["Rescheduled by client"]);
  });

  it("follows several reschedules and stops on a cycle", () => {
    const third = appt("a2", { created_at: "2026-10-25T12:00:00Z" });
    const events = [
      ...chain,
      ev("a2", "created", { actor_type: "client", source: "reschedule_link", original_appointment_id: "a1", created_at: "2026-10-25T12:00:00Z" }),
    ];
    const a = attribute("a2", [original, successor, third], events);
    expect(attributionSummary(a!).booked).toBe("Booked by Emma Sample · Practitioner");
    expect(attributionSummary(a!).changes).toEqual(["Rescheduled by client", "Rescheduled by client"]);

    const loop = [
      ev("x1", "created", { actor_type: "client", source: "reschedule_link", original_appointment_id: "x2" }),
      ev("x2", "created", { actor_type: "client", source: "reschedule_link", original_appointment_id: "x1" }),
    ];
    const b = attribute("x1", [appt("x1"), appt("x2")], loop);
    expect(b!.booked.actor).toEqual({ kind: "unknown" });
  });
});

describe("name and role at the time (0519 snapshot)", () => {
  it("prefers the stored name and role over today's", () => {
    const a = attribute("a1", [appt("a1", { created_by_practitioner_id: EMMA })],
      [ev("a1", "created", { actor_practitioner_id: EMMA, actor_role: "owner", actor_display_name: "Emma Before" })]);
    expect(attributionSummary(a!).booked).toBe("Booked by Emma Before · Owner");
  });

  it("falls back to today's name when the row has no snapshot", () => {
    const a = attribute("a1", [appt("a1", { created_by_practitioner_id: EMMA })],
      [ev("a1", "created", { actor_practitioner_id: EMMA })]);
    expect(attributionSummary(a!).booked).toBe("Booked by Emma Sample · Practitioner");
  });

  it("uses the stored role even when the name is withheld", () => {
    const a = attribute("a1", [appt("a1", { created_by_practitioner_id: EMMA })],
      [ev("a1", "created", { actor_practitioner_id: EMMA, actor_role: "owner" })]);
    expect(attributionSummary(a!).booked).toBe("Booked by Emma Sample · Owner");
  });

  it("keeps a receptionist anonymous for a viewer without access, even with a stored role", () => {
    const a = attribute("a1", [appt("a1", { created_by_receptionist_id: SARAH })],
      [ev("a1", "created", { actor_type: "receptionist", actor_receptionist_id: SARAH, actor_role: "receptionist" })],
      { viewer: EMMA, dir: directory({ receptionists: null }) });
    expect(attributionSummary(a!).booked).toBe("Booked by a receptionist");
  });

  it("applies the snapshot to later changes too, and still marks staff who left", () => {
    const a = attribute("a1", [appt("a1", { created_by_practitioner_id: OWNER })], [
      ev("a1", "created", { actor_practitioner_id: OWNER }),
      ev("a1", "moved", { actor_practitioner_id: LEFT, actor_role: "practitioner", actor_display_name: "Robin Earlier", created_at: "2026-11-02T10:00:00Z" }),
    ]);
    expect(attributionSummary(a!).changes).toEqual(["Rescheduled by Robin Earlier · Former practitioner"]);
  });

  it("never treats a client row's snapshot fields as staff", () => {
    const a = attribute("a1", [appt("a1")],
      [ev("a1", "created", { actor_type: "client", source: "public_booking", actor_role: "owner", actor_display_name: "Not Staff" })]);
    expect(attributionSummary(a!).booked).toBe("Booked by client");
  });
});
