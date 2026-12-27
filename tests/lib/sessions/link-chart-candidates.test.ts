import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { loadLinkableVisits } = await import("@/lib/sessions/link-chart-candidates");

// #2326 follow-up (a): the chart offers only visits link_chart_to_appointment (0516) would accept: on the chart's day or today, this
// client's, this practitioner's or unassigned, confirmed or completed, and with no live chart of their own.
type Calls = Array<{ table: string; op: string; args: unknown[] }>;
function fake(appointments: unknown[] | null, charted: unknown[] | null, calls: Calls) {
  return {
    from(table: string) {
      const b: Record<string, unknown> = {};
      for (const op of ["select", "eq", "in", "gte", "lt", "order", "limit", "range", "is"]) {
        b[op] = (...args: unknown[]) => (calls.push({ table, op, args }), b);
      }
      b.then = (resolve: (v: unknown) => void) =>
        resolve(table === "appointments" ? { data: appointments, error: appointments ? null : { code: "x" } } : { data: charted, error: charted ? null : { code: "x" } });
      return b;
    },
  } as never;
}

const NOW = new Date("2026-12-17T18:00:00Z");
const base = { studioId: "st", clientId: "c1", practitionerId: "p1", chartStartedAt: "2026-12-17T17:00:00Z", timezone: "America/Toronto", timeFormat: "12h" as const, now: NOW };

describe("linkable visits for a chart from today", () => {
  it("keeps this practitioner's and unassigned visits without a chart, with a studio-time label", async () => {
    const calls: Calls = [];
    const visits = await loadLinkableVisits(
      fake(
        [
          { id: "a1", starts_at: "2026-12-17T19:30:00Z", practitioner_id: "p1" },
          { id: "a2", starts_at: "2026-12-17T20:00:00Z", practitioner_id: "p2" },
          { id: "a3", starts_at: "2026-12-17T21:00:00Z", practitioner_id: null },
          { id: "a4", starts_at: "2026-12-17T22:00:00Z", practitioner_id: "p1" },
        ],
        [{ appointment_id: "a4" }],
        calls,
      ),
      base,
    );
    expect(visits).toEqual([
      { id: "a1", timeLabel: "2:30 PM" },
      { id: "a3", timeLabel: "4:00 PM" },
    ]);
    const appt = calls.filter((c) => c.table === "appointments");
    expect(appt).toContainEqual({ table: "appointments", op: "eq", args: ["studio_id", "st"] });
    expect(appt).toContainEqual({ table: "appointments", op: "eq", args: ["client_id", "c1"] });
    expect(appt).toContainEqual({ table: "appointments", op: "in", args: ["status", ["confirmed", "completed"]] });
    expect(appt).toContainEqual({ table: "appointments", op: "gte", args: ["starts_at", "2026-12-17T05:00:00.000Z"] });
    expect(appt).toContainEqual({ table: "appointments", op: "lt", args: ["starts_at", "2026-12-18T05:00:00.000Z"] });
  });

  it("with a chart for each treatment, only a chart of the same treatment takes the visit away", async () => {
    const appts = ["a1", "a2"].map((id) => ({ id, starts_at: "2026-12-17T19:30:00Z", practitioner_id: "p1" }));
    const charted = [{ appointment_id: "a1", modality: "electrolysis" }, { appointment_id: "a2", modality: "laser" }];
    const offered = async (onlyModality: "laser" | null) => (await loadLinkableVisits(fake(appts, charted, []), { ...base, onlyModality }))?.map((v) => v.id);
    expect(await offered("laser")).toEqual(["a1"]);
    expect(await offered(null)).toEqual([]);
  });

  it("answers null when a read fails, so the chart never says there is no visit", async () => {
    expect(await loadLinkableVisits(fake(null, [], []), base)).toBeNull();
    expect(await loadLinkableVisits(fake([{ id: "a1", starts_at: "2026-12-17T19:30:00Z", practitioner_id: "p1" }], null, []), base)).toBeNull();
    expect(await loadLinkableVisits(fake([], [], []), base)).toEqual([]);
  });
});

function byDay(appointments: Array<{ id: string; starts_at: string; practitioner_id: string | null }>, failFrom?: string) {
  return {
    from(table: string) {
      let from = "";
      let to = "";
      const b: Record<string, unknown> = {};
      for (const op of ["select", "eq", "in", "order", "is", "range"]) b[op] = () => b;
      b.gte = (_: string, v: string) => ((from = v), b);
      b.lt = (_: string, v: string) => ((to = v), b);
      b.then = (resolve: (v: unknown) => void) => {
        if (table === "sessions") return resolve({ data: [], error: null });
        if (failFrom && from === failFrom) return resolve({ data: null, error: { code: "x" } });
        const at = (iso: string) => Date.parse(iso);
        return resolve({ data: appointments.filter((x) => at(x.starts_at) >= at(from) && at(x.starts_at) < at(to)), error: null });
      };
      return b;
    },
  } as never;
}

describe("a chart from an earlier day", () => {
  const old = { ...base, chartStartedAt: "2026-12-15T03:30:00Z" };
  const appts = [
    { id: "today", starts_at: "2026-12-17T19:30:00Z", practitioner_id: "p1" },
    { id: "chart-day", starts_at: "2026-12-14T20:00:00Z", practitioner_id: "p1" },
    { id: "between", starts_at: "2026-12-16T20:00:00Z", practitioner_id: "p1" },
  ];
  it("is offered the visit on its own studio day first, with that date, then today's", async () => {
    expect(await loadLinkableVisits(byDay(appts), old)).toEqual([
      { id: "chart-day", timeLabel: "3:00 PM", dateLabel: "Dec 14, 2026" },
      { id: "today", timeLabel: "2:30 PM" },
    ]);
  });
  it("answers null when either day cannot be read", async () => {
    expect(await loadLinkableVisits(byDay(appts, "2026-12-17T05:00:00.000Z"), old)).toBeNull();
    expect(await loadLinkableVisits(byDay(appts, "2026-12-14T05:00:00.000Z"), old)).toBeNull();
  });
  it("still offers at most five across both days", async () => {
    const many = (prefix: string, day: string) => Array.from({ length: 4 }, (_, i) => ({ id: `${prefix}${i}`, starts_at: `${day}T${15 + i}:00:00Z`, practitioner_id: "p1" }));
    const got = await loadLinkableVisits(byDay([...many("t", "2026-12-17"), ...many("c", "2026-12-14")]), old);
    expect(got?.map((v) => v.id)).toEqual(["c0", "c1", "c2", "c3", "t0"]);
  });
});

// Codex P2 on #2326: the cap must apply to ELIGIBLE visits, not to the raw day's rows.
function paging(appointments: Array<{ id: string; starts_at: string; practitioner_id: string | null }>, chartedIds: string[]) {
  return {
    from(table: string) {
      let lo = 0;
      let hi = Number.POSITIVE_INFINITY;
      let ids: string[] | null = null;
      const b: Record<string, unknown> = {};
      for (const op of ["select", "eq", "gte", "lt", "order", "is", "or"]) b[op] = () => b;
      b.in = (col: string, v: string[]) => ((col === "appointment_id" ? (ids = v) : null), b);
      b.limit = (n: number) => ((hi = lo + n - 1), b);
      b.range = (a: number, z: number) => ((lo = a), (hi = z), b);
      b.then = (resolve: (v: unknown) => void) =>
        resolve(
          table === "appointments"
            ? { data: appointments.slice(lo, hi + 1), error: null }
            : { data: chartedIds.filter((id) => !ids || ids.includes(id)).map((id) => ({ appointment_id: id })), error: null },
        );
      return b;
    },
  } as never;
}

describe("the five-visit cap counts only visits that can be linked", () => {
  const day = (i: number) => `2026-12-17T${String(14 + i).padStart(2, "0")}:00:00Z`;
  it("offers a sixth visit when the first five already have charts", async () => {
    const appts = Array.from({ length: 7 }, (_, i) => ({ id: `a${i + 1}`, starts_at: day(i), practitioner_id: "p1" }));
    const visits = await loadLinkableVisits(paging(appts, ["a1", "a2", "a3", "a4", "a5"]), base);
    expect(visits?.map((v) => v.id)).toEqual(["a6", "a7"]);
  });
  it("offers a visit that comes after five belonging to another practitioner", async () => {
    const appts = Array.from({ length: 6 }, (_, i) => ({ id: `a${i + 1}`, starts_at: day(i), practitioner_id: i < 5 ? "p2" : "p1" }));
    expect((await loadLinkableVisits(paging(appts, []), base))?.map((v) => v.id)).toEqual(["a6"]);
  });
  it("still offers at most five", async () => {
    const appts = Array.from({ length: 9 }, (_, i) => ({ id: `a${i + 1}`, starts_at: day(i), practitioner_id: "p1" }));
    expect(await loadLinkableVisits(paging(appts, []), base)).toHaveLength(5);
  });
});
