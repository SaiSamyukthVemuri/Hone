import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { loadTodaysLinkableVisits } = await import("@/lib/sessions/link-chart-candidates");

// #2326 follow-up (a): the chart offers only visits link_chart_to_appointment (0516) would accept: today's, this
// client's, this practitioner's or unassigned, confirmed or completed, and with no live chart of their own.
type Calls = Array<{ table: string; op: string; args: unknown[] }>;
function fake(appointments: unknown[] | null, charted: unknown[] | null, calls: Calls) {
  return {
    from(table: string) {
      const b: Record<string, unknown> = {};
      for (const op of ["select", "eq", "in", "gte", "lt", "order", "limit", "is"]) {
        b[op] = (...args: unknown[]) => (calls.push({ table, op, args }), b);
      }
      b.then = (resolve: (v: unknown) => void) =>
        resolve(table === "appointments" ? { data: appointments, error: appointments ? null : { code: "x" } } : { data: charted, error: charted ? null : { code: "x" } });
      return b;
    },
  } as never;
}

const NOW = new Date("2026-12-17T18:00:00Z");
const base = { studioId: "st", clientId: "c1", practitionerId: "p1", timezone: "America/Toronto", timeFormat: "12h" as const, now: NOW };

describe("today's linkable visits", () => {
  it("keeps this practitioner's and unassigned visits without a chart, with a studio-time label", async () => {
    const calls: Calls = [];
    const visits = await loadTodaysLinkableVisits(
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

  it("offers nothing when a read fails", async () => {
    expect(await loadTodaysLinkableVisits(fake(null, [], []), base)).toEqual([]);
    expect(await loadTodaysLinkableVisits(fake([{ id: "a1", starts_at: "2026-12-17T19:30:00Z", practitioner_id: "p1" }], null, []), base)).toEqual([]);
  });
});
