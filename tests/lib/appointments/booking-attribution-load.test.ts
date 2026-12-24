import { describe, expect, it } from "vitest";
import { attributionSummary } from "@/lib/appointments/booking-attribution";
import { ATTRIBUTION_AUDIT_SELECT, loadBookingAttribution } from "@/lib/appointments/booking-attribution-load";

const STUDIO = "00000000-0000-4000-8000-000000000001";
const VIEWER = "00000000-0000-4000-8000-0000000000a1";
const OTHER = "00000000-0000-4000-8000-0000000000a2";
const DESK = "00000000-0000-4000-8000-0000000000b1";
const A0 = "00000000-0000-4000-8000-0000000000c0";
const A1 = "00000000-0000-4000-8000-0000000000c1";
const A2 = "00000000-0000-4000-8000-0000000000c2";

const API_MAX_ROWS = 1000;

type Row = Record<string, unknown>;
type Query = { table: string; select: string; eq: Record<string, unknown>; in: Record<string, unknown[]> };

function fakeDb(tables: Record<string, Row[]>, failing: string[] = [], names: Row[] | "error" = [], failNamesFrom = Infinity) {
  const log: Query[] = [];
  const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const db = {
    rpc(fn: string, args: Record<string, unknown>) {
      rpcCalls.push({ fn, args });
      let orderBy: string | null = null;
      let from = 0;
      let to = Infinity;
      const run = () => {
        if (names === "error" || from >= failNamesFrom) return { data: null, error: { code: "PGRST202" } };
        const column = orderBy;
        const rows = column ? [...names].sort((a, b) => String(a[column]).localeCompare(String(b[column]))) : names;
        return { data: rows.slice(from, Math.min(to + 1, from + API_MAX_ROWS)), error: null };
      };
      const chain = {
        order(column: string) { orderBy = column; return chain; },
        range(start: number, end: number) { from = start; to = end; return chain; },
        then(resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) {
          return Promise.resolve(run()).then(resolve, reject);
        },
      };
      return chain;
    },
    from(table: string) {
      const q: Query = { table, select: "", eq: {}, in: {} };
      log.push(q);
      const run = () => {
        if (failing.includes(table)) return { data: null, error: { code: "XX000" } };
        const rows = (tables[table] ?? []).filter((row) =>
          Object.entries(q.eq).every(([k, v]) => row[k] === v)
          && Object.entries(q.in).every(([k, vs]) => vs.includes(row[k])));
        return { data: rows, error: null };
      };
      const chain = {
        select(columns: string) { q.select = columns; return chain; },
        eq(column: string, value: unknown) { q.eq[column] = value; return chain; },
        in(column: string, values: unknown[]) { q.in[column] = values; return chain; },
        then(resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) {
          return Promise.resolve(run()).then(resolve, reject);
        },
      };
      return chain;
    },
  };
  return { db: db as never, log, rpcCalls };
}

const practitioners = [
  { id: VIEWER, studio_id: STUDIO, display_name: "Alex Example", role: "owner", active: true },
  { id: OTHER, studio_id: STUDIO, display_name: "Emma Sample", role: "practitioner", active: true },
];
const receptionists = [{ id: DESK, studio_id: STUDIO, display_name: "Sarah Desk", active: true }];

function audit(appointment_id: string, extra: Row): Row {
  return {
    studio_id: STUDIO, appointment_id, action: "created", actor_type: "practitioner",
    actor_practitioner_id: null, actor_receptionist_id: null, created_at: "2026-11-01T10:00:00Z",
    source: null, reason: null, original_appointment_id: null, ...extra,
  };
}

describe("loadBookingAttribution permissions", () => {
  const tables = {
    practitioners,
    studio_receptionists: receptionists,
    appointments: [
      { id: A1, studio_id: STUDIO, created_at: "2026-11-01T10:00:00Z", created_by_practitioner_id: null, created_by_receptionist_id: DESK },
    ],
    appointment_audit: [audit(A1, { actor_type: "receptionist", actor_receptionist_id: DESK, source: "receptionist_booking_command" })],
  };

  it("an owner sees the receptionist's name", async () => {
    const { db, log } = fakeDb(tables);
    const map = await loadBookingAttribution(db, { studioId: STUDIO, appointmentIds: [A1], viewer: { practitionerId: VIEWER, role: "owner" } });
    expect(attributionSummary(map!.get(A1)!).booked).toBe("Booked by Sarah Desk · Receptionist");
    expect(log.some((q) => q.table === "studio_receptionists")).toBe(true);
  });

  it("a non-owner practitioner never reads receptionist rows and sees only the role", async () => {
    const { db, log } = fakeDb(tables);
    const map = await loadBookingAttribution(db, { studioId: STUDIO, appointmentIds: [A1], viewer: { practitionerId: OTHER, role: "practitioner" } });
    expect(attributionSummary(map!.get(A1)!).booked).toBe("Booked by a receptionist");
    expect(log.some((q) => q.table === "studio_receptionists")).toBe(false);
  });

  it("scopes every read to the studio and never selects audit details whole", async () => {
    const { db, log } = fakeDb(tables);
    await loadBookingAttribution(db, { studioId: STUDIO, appointmentIds: [A1], viewer: { practitionerId: VIEWER, role: "owner" } });
    expect(log.length).toBeGreaterThan(0);
    for (const q of log) expect(q.eq.studio_id).toBe(STUDIO);
    const auditSelect = log.find((q) => q.table === "appointment_audit")!.select;
    expect(auditSelect).toBe(ATTRIBUTION_AUDIT_SELECT);
    expect(auditSelect.split(",").map((c) => c.trim())).not.toContain("details");
    expect(auditSelect).not.toMatch(/(^|[\s,])details(\s*,|$)/);
    expect(auditSelect).not.toMatch(/email|notes|actor_id(?!\w)|actor_display_name/);
  });

  it("returns null (render nothing) when a read fails", async () => {
    for (const table of ["appointments", "appointment_audit", "practitioners", "studio_receptionists"]) {
      const { db } = fakeDb(tables, [table]);
      const map = await loadBookingAttribution(db, { studioId: STUDIO, appointmentIds: [A1], viewer: { practitionerId: VIEWER, role: "owner" } });
      expect(map, table).toBeNull();
    }
  });

  it("does not credit another studio's evidence", async () => {
    const { db } = fakeDb({
      ...tables,
      appointment_audit: [{ ...audit(A1, { actor_type: "client", source: "public_booking" }), studio_id: "other-studio" }],
    });
    const map = await loadBookingAttribution(db, { studioId: STUDIO, appointmentIds: [A1], viewer: { practitionerId: VIEWER, role: "owner" } });
    // Without its own audit row the creator column still credits the receptionist; the foreign client row is ignored.
    expect(attributionSummary(map!.get(A1)!).booked).toBe("Booked by Sarah Desk · Receptionist");
  });
});

describe("loadBookingAttribution reschedule chains", () => {
  it("fetches the replaced appointments to credit the original booker", async () => {
    const { db, log } = fakeDb({
      practitioners,
      studio_receptionists: receptionists,
      appointments: [
        { id: A0, studio_id: STUDIO, created_at: "2026-10-01T08:00:00Z", created_by_practitioner_id: OTHER, created_by_receptionist_id: null },
        { id: A1, studio_id: STUDIO, created_at: "2026-10-10T08:00:00Z", created_by_practitioner_id: null, created_by_receptionist_id: null },
        { id: A2, studio_id: STUDIO, created_at: "2026-10-20T08:00:00Z", created_by_practitioner_id: null, created_by_receptionist_id: null },
      ],
      appointment_audit: [
        audit(A0, { actor_practitioner_id: OTHER, created_at: "2026-10-01T08:00:00Z" }),
        audit(A1, { actor_type: "client", source: "reschedule_link", original_appointment_id: A0, created_at: "2026-10-10T08:00:00Z" }),
        audit(A2, { actor_type: "client", source: "reschedule_link", original_appointment_id: A1, created_at: "2026-10-20T08:00:00Z" }),
      ],
    });
    const map = await loadBookingAttribution(db, { studioId: STUDIO, appointmentIds: [A2], viewer: { practitionerId: VIEWER, role: "owner" } });
    const attribution = map!.get(A2)!;
    expect(attributionSummary(attribution).booked).toBe("Booked by Emma Sample · Practitioner");
    expect(attribution.booked.at).toBe("2026-10-01T08:00:00Z");
    expect(log.filter((q) => q.table === "appointments").map((q) => q.in.id)).toEqual([[A2], [A1], [A0]]);
  });
});

describe("loadBookingAttribution stored names (0519)", () => {
  const tables = {
    practitioners,
    studio_receptionists: receptionists,
    appointments: [
      { id: A1, studio_id: STUDIO, created_at: "2026-11-01T10:00:00Z", created_by_practitioner_id: OTHER, created_by_receptionist_id: null },
    ],
    appointment_audit: [audit(A1, { id: "audit-1", actor_practitioner_id: OTHER, actor_role: "practitioner" })],
  };

  it("shows the name stored at the time, read through the masking function", async () => {
    const { db, rpcCalls } = fakeDb(tables, [], [{ audit_id: "audit-1", actor_display_name: "Emma Before" }]);
    const map = await loadBookingAttribution(db, { studioId: STUDIO, appointmentIds: [A1], viewer: { practitionerId: VIEWER, role: "owner" } });
    expect(attributionSummary(map!.get(A1)!).booked).toBe("Booked by Emma Before · Practitioner");
    expect(rpcCalls).toEqual([{ fn: "appointment_audit_actor_names", args: { p_studio_id: STUDIO, p_appointment_ids: [A1] } }]);
  });

  it("falls back to today's name when the stored names cannot be read", async () => {
    const { db } = fakeDb(tables, [], "error");
    const map = await loadBookingAttribution(db, { studioId: STUDIO, appointmentIds: [A1], viewer: { practitionerId: VIEWER, role: "owner" } });
    expect(attributionSummary(map!.get(A1)!).booked).toBe("Booked by Emma Sample · Practitioner");
  });
  describe("with more than 1,000 stored names in one read", () => {
    const uuid = (prefix: string, n: number) => `${prefix}-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const ids = Array.from({ length: 160 }, (_, i) => uuid("aaaaaaaa", i));
    const events = ids.flatMap((id, i) => Array.from({ length: 8 }, (_, j) => audit(id, {
      id: uuid("eeeeeeee", i * 8 + j), action: j === 0 ? "created" : "moved", actor_practitioner_id: OTHER, actor_role: "practitioner",
    })));
    const many = {
      practitioners,
      studio_receptionists: receptionists,
      appointments: ids.map((id) => ({ id, studio_id: STUDIO, created_at: "2026-11-01T10:00:00Z", created_by_practitioner_id: OTHER, created_by_receptionist_id: null })),
      appointment_audit: events,
    };
    const stored = events.map((event) => ({ audit_id: event.id, actor_display_name: "Emma Before" })).reverse();
    const scope = { studioId: STUDIO, appointmentIds: ids, viewer: { practitionerId: VIEWER, role: "owner" } };

    it("shows the stored name on every appointment, not today's name past the API row limit", async () => {
      expect(stored.length).toBe(1280);
      const { db } = fakeDb(many, [], stored);
      const map = await loadBookingAttribution(db, scope);
      const lines = [...map!.values()].flatMap((a) => [attributionSummary(a).booked, ...attributionSummary(a).changes]);
      expect(lines).toHaveLength(1280);
      expect(lines.filter((line) => !line.includes("Emma Before"))).toEqual([]);
      expect([...map!.values()].some((a) => a.storedNamesUnavailable)).toBe(false);
    });

    it("never mixes stored and current names when a later page fails, and says the names are current", async () => {
      const { db } = fakeDb(many, [], stored, 1000);
      const map = await loadBookingAttribution(db, scope);
      const all = [...map!.values()];
      expect(all.every((a) => attributionSummary(a).booked === "Booked by Emma Sample · Practitioner")).toBe(true);
      expect(all.every((a) => a.storedNamesUnavailable === true)).toBe(true);
    });
  });
});
