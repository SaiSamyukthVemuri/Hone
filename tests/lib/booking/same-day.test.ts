import { describe, expect, it, vi } from "vitest";
import { checkSameDay, decideSameDay, sameDayAck, sameDayWindow, type SameDayInput } from "@/lib/booking/same-day";

const STUDIO = "11111111-1111-4111-8111-111111111111";
const CLIENT = "33333333-3333-4333-8333-333333333333";
const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

type Row = { id: string; starts_at: string; duration_minutes: number; status: string; service?: { name: string } | null };
const row = (id: string, startsAt: string, extra: Partial<Row> = {}): Row => ({
  id,
  starts_at: startsAt,
  duration_minutes: 45,
  status: "confirmed",
  service: { name: "Synthetic treatment" },
  ...extra,
});

const input = (over: Partial<SameDayInput> = {}): SameDayInput => ({
  studioId: STUDIO,
  clientId: CLIENT,
  timezone: "America/New_York",
  proposedStart: new Date("2027-01-12T20:00:00Z"),
  durationMinutes: 30,
  ...over,
});

function fakeDb(rows: Row[] | null, error: { code: string } | null = null) {
  const calls: Array<[string, ...unknown[]]> = [];
  const builder: Record<string, unknown> = {};
  for (const m of ["select", "eq", "gte", "lt", "order"]) {
    builder[m] = (...args: unknown[]) => {
      calls.push([m, ...args]);
      return builder;
    };
  }
  builder.limit = (...args: unknown[]) => {
    calls.push(["limit", ...args]);
    return Promise.resolve({ data: rows, error });
  };
  const db = { from: (t: string) => { calls.push(["from", t]); return builder; } };
  return { db: db as never, calls };
}

describe("same-day check: what counts", () => {
  it("warns about another confirmed appointment on the same studio-local date", () => {
    const d = decideSameDay([row(A, "2027-01-12T15:00:00Z")], input());
    expect(d.kind).toBe("warn");
    if (d.kind !== "warn") return;
    expect(d.warning.localDate).toBe("2027-01-12");
    expect(d.warning.proposed).toEqual({ startsAt: "2027-01-12T20:00:00.000Z", durationMinutes: 30 });
    expect(d.warning.existing).toEqual([{ startsAt: "2027-01-12T15:00:00.000Z", durationMinutes: 45, serviceName: "Synthetic treatment" }]);
  });

  it("never counts cancelled, completed or no-show appointments", () => {
    for (const status of ["cancelled", "completed", "no_show"]) {
      expect(decideSameDay([row(A, "2027-01-12T15:00:00Z", { status })], input()).kind).toBe("proceed");
    }
  });

  it("never counts the appointment being rescheduled", () => {
    expect(decideSameDay([row(A, "2027-01-12T15:00:00Z")], input({ excludeAppointmentId: A })).kind).toBe("proceed");
    const d = decideSameDay([row(A, "2027-01-12T15:00:00Z"), row(B, "2027-01-12T16:00:00Z")], input({ excludeAppointmentId: A }));
    expect(d.kind === "warn" && d.warning.existing.map((e) => e.startsAt)).toEqual(["2027-01-12T16:00:00.000Z"]);
  });
});

describe("same-day check: couples and several services", () => {
  // Each person in a couple is their own client record, so the database filter decides who counts.
  function studioDb(rows: Array<Row & { studio_id: string; client_id: string }>) {
    let kept = rows;
    const builder: Record<string, unknown> = {};
    for (const m of ["select", "gte", "lt", "order"]) builder[m] = () => builder;
    builder.eq = (key: keyof (typeof rows)[number], value: string) => {
      kept = kept.filter((r) => r[key] === value);
      return builder;
    };
    builder.limit = async () => ({ data: kept, error: null });
    return { from: () => builder } as never;
  }

  it("a partner's visit that day, or the same client id in another studio, gives no warning", async () => {
    const partner = { ...row(A, "2027-01-12T15:00:00Z"), studio_id: STUDIO, client_id: B };
    const elsewhere = { ...row(C, "2027-01-12T16:00:00Z"), studio_id: B, client_id: CLIENT };
    expect(await checkSameDay(studioDb([partner, elsewhere]), input())).toEqual({ kind: "proceed" });
    const own = { ...row(C, "2027-01-12T17:00:00Z"), studio_id: STUDIO, client_id: CLIENT };
    const d = await checkSameDay(studioDb([partner, elsewhere, own]), input());
    expect(d.kind === "warn" && d.warning.existing.map((e) => e.startsAt)).toEqual(["2027-01-12T17:00:00.000Z"]);
  });

  it("several services that day are all listed by name in time order, and keeping them books", () => {
    const rows = [
      row(B, "2027-01-12T17:00:00Z", { service: { name: "Second service" } }),
      row(A, "2027-01-12T15:00:00Z", { service: { name: "First service" } }),
    ];
    const d = decideSameDay(rows, input());
    if (d.kind !== "warn") throw new Error("expected a warning");
    expect(d.warning.existing.map((e) => e.serviceName)).toEqual(["First service", "Second service"]);
    expect(decideSameDay(rows, input({ ack: d.warning.ack })).kind).toBe("proceed");
  });
});

describe("same-day check: studio-local day boundaries", () => {
  it("23:30 local belongs to that day, not the next UTC day", () => {
    const late = new Date("2027-01-13T04:30:00Z");
    expect(decideSameDay([row(A, "2027-01-12T14:00:00Z")], input({ proposedStart: late })).kind).toBe("warn");
    expect(decideSameDay([row(A, "2027-01-13T15:00:00Z")], input({ proposedStart: late })).kind).toBe("proceed");
  });

  it("00:15 local the next morning is a different day from 23:30 the night before", () => {
    const d = decideSameDay([row(A, "2027-01-13T04:30:00Z")], input({ proposedStart: new Date("2027-01-13T05:15:00Z") }));
    expect(d.kind).toBe("proceed");
  });

  it("on the spring-forward day (23 hours) both ends of the day are the same date", () => {
    const morning = "2027-03-14T05:30:00Z";
    const night = new Date("2027-03-15T03:30:00Z");
    const d = decideSameDay([row(A, morning)], input({ proposedStart: night }));
    expect(d.kind).toBe("warn");
    expect(d.kind === "warn" && d.warning.localDate).toBe("2027-03-14");
  });

  it("on the fall-back day (25 hours) the repeated 01:30 hour and 23:30 are the same date", () => {
    const repeated = "2027-11-07T06:30:00Z";
    const d = decideSameDay([row(A, repeated)], input({ proposedStart: new Date("2027-11-08T04:30:00Z") }));
    expect(d.kind).toBe("warn");
    expect(d.kind === "warn" && d.warning.localDate).toBe("2027-11-07");
  });

  it("uses the studio's timezone, not the server's", () => {
    const tokyo = input({ timezone: "Asia/Tokyo", proposedStart: new Date("2027-01-12T14:30:00Z") });
    expect(decideSameDay([row(A, "2027-01-12T16:00:00Z")], tokyo).kind).toBe("proceed");
    expect(decideSameDay([row(A, "2027-01-12T01:00:00Z")], tokyo).kind).toBe("warn");
    const auckland = input({ timezone: "Pacific/Auckland", proposedStart: new Date("2027-01-12T10:30:00Z") });
    expect(decideSameDay([row(A, "2027-01-12T11:30:00Z")], auckland).kind).toBe("proceed");
  });

  it("queries a padded UTC window that always contains the whole local day", () => {
    for (const tz of ["Pacific/Kiritimati", "Pacific/Pago_Pago", "America/New_York", "Asia/Kathmandu"]) {
      const start = new Date("2027-03-14T12:00:00Z");
      const w = sameDayWindow(start, tz);
      expect(Date.parse(w.fromIso)).toBeLessThanOrEqual(Date.parse(`${w.localDate}T00:00:00Z`) - 14 * 3_600_000);
      expect(Date.parse(w.toIso)).toBeGreaterThanOrEqual(Date.parse(`${w.localDate}T24:00:00Z`) + 12 * 3_600_000);
    }
  });
});

describe("same-day check: acknowledgement", () => {
  it("Keep both proceeds when the acknowledged set is unchanged", () => {
    const first = decideSameDay([row(A, "2027-01-12T15:00:00Z")], input());
    if (first.kind !== "warn") throw new Error("expected a warning");
    expect(decideSameDay([row(A, "2027-01-12T15:00:00Z")], input({ ack: first.warning.ack })).kind).toBe("proceed");
  });

  it("warns again when another same-day appointment appeared after the acknowledgement", () => {
    const ack = sameDayAck("2027-01-12", [A]);
    const d = decideSameDay([row(A, "2027-01-12T15:00:00Z"), row(B, "2027-01-12T17:00:00Z")], input({ ack }));
    expect(d.kind).toBe("warn");
    expect(d.kind === "warn" && d.warning.existing).toHaveLength(2);
  });

  it("an acknowledgement for one date never carries to another", () => {
    expect(sameDayAck("2027-01-12", [A])).not.toBe(sameDayAck("2027-01-13", [A]));
    expect(sameDayAck("2027-01-12", [A, B])).toBe(sameDayAck("2027-01-12", [B, A]));
  });
});

describe("same-day check: what is read and returned", () => {
  it("staff see the time, duration and service, never an appointment id or practitioner", () => {
    const d = decideSameDay([row(A, "2027-01-12T15:00:00Z")], input());
    if (d.kind !== "warn") throw new Error("expected a warning");
    expect(Object.keys(d.warning.existing[0]).sort()).toEqual(["durationMinutes", "serviceName", "startsAt"]);
    expect(JSON.stringify(d.warning)).not.toContain(A);
  });

  it("reads only this client's confirmed appointments in this studio", async () => {
    const { db, calls } = fakeDb([row(C, "2027-01-12T15:00:00Z")]);
    await checkSameDay(db, input());
    expect(calls).toContainEqual(["from", "appointments"]);
    expect(calls).toContainEqual(["eq", "studio_id", STUDIO]);
    expect(calls).toContainEqual(["eq", "client_id", CLIENT]);
    expect(calls).toContainEqual(["eq", "status", "confirmed"]);
    const select = calls.find((c) => c[0] === "select")?.[1] as string;
    expect(select).not.toMatch(/practitioner|client|notes/);
  });

  it("a failed read proceeds without a warning and logs no client data", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { db } = fakeDb(null, { code: "PGRST301" });
    expect(await checkSameDay(db, input())).toEqual({ kind: "proceed" });
    expect(log.mock.calls.flat().join(" ")).not.toContain(CLIENT);
    log.mockRestore();
  });
});
