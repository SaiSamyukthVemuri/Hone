import { beforeEach, describe, expect, it, vi } from "vitest";
type Call = { table: string; filters: string[] };
const calls = vi.hoisted(() => [] as Array<{ table: string; filters: string[] }>);
const visits = vi.hoisted(() => [] as Array<{ id: string; starts_at: string; ends_at: string; updated_at: string }>);
vi.mock("@/lib/supabase/server", () => {
  function builder(table: string) {
    const rec = { table, filters: [] as string[] };
    calls.push(rec);
    let start = "";
    let afterId = "";
    const proxy: unknown = new Proxy(
      {},
      {
        get(_t, prop: string) {
          if (prop === "then") return (resolve: (v: unknown) => void) => {
            const data = table === "appointments" ? visits.filter(v => v.starts_at >= start && v.id > afterId) : [];
            resolve({ data, count: data.length, error: null });
          };
          return (...args: unknown[]) => {
            if (prop === "gte" && args[0] === "starts_at") start = String(args[1]);
            if (prop === "gt" && args[0] === "id") afterId = String(args[1]);
            if (prop === "or") rec.filters.push(`or(${String(args[0])})`);
            if (["eq", "gt", "gte", "lt", "lte", "neq", "in", "is"].includes(prop)) rec.filters.push(`${prop}(${String(args[0])}, ${String(args[1])})`);
            return proxy;
          };
        },
      },
    );
    return proxy;
  }
  return { createClient: async () => ({ from: (table: string) => builder(table) }) };
});
import { loadCalendarAppointments } from "@/app/(app)/calendar/load-calendar-appointments";
import { calendarFingerprint } from "@/lib/calendar/change-fingerprint";
import { getBlockouts, getRecurringBreakOccurrencesForRange, getTimedBlocksForRange } from "@/lib/booking/queries";
import { readCalendarFingerprint } from "@/lib/calendar/change-probe-read";
import { calendarLoadRange, type CalendarView } from "@/lib/calendar/calendar-load-range";
const STUDIO = "11111111-1111-4111-8111-111111111111";
const TZ = "America/Toronto";
function byTable(list: Call[]) {
  const out = new Map<string, string[][]>();
  for (const c of list) out.set(c.table, [...(out.get(c.table) ?? []), [...c.filters].sort()]);
  return out;
}
beforeEach(() => {
  calls.length = 0;
  visits.length = 0;
});
const CASES: Array<[CalendarView, string]> = [
  ["day", "2026-11-18"],
  ["week", "2026-11-15"],
  ["month", "2026-11-01"],
];
describe("the probe covers the visible grid, excluding sidebar-only visits", () => {
  for (const [view, anchor] of CASES) {
    it(`${view}: same tables, studio, grid range and fingerprint`, async () => {
      const { startUtc, endUtc } = calendarLoadRange(view, anchor, TZ);
      const s = startUtc.toISOString();
      const e = endUtc.toISOString();
      const lookback = new Date(startUtc.getTime() - 86400000).toISOString();
      visits.push(
        { id: "overnight", starts_at: lookback, ends_at: new Date(startUtc.getTime() + 60000).toISOString(), updated_at: s },
        { id: "grid", starts_at: s, ends_at: e, updated_at: s },
      );
      const [{ appointments, boundaryCrossers }] = await Promise.all([
        loadCalendarAppointments(STUDIO, startUtc, endUtc),
        getTimedBlocksForRange(STUDIO, s, e),
        getBlockouts(STUDIO),
        getRecurringBreakOccurrencesForRange(STUDIO, s, e),
      ]);
      const page = byTable(calls);
      calls.length = 0;
      const fingerprint = await readCalendarFingerprint({ studioId: STUDIO, timezone: TZ, view, anchor });
      expect(boundaryCrossers.map(row => row.id)).toEqual(["overnight"]);
      expect(appointments.map(row => row.id)).toEqual(["grid"]);
      expect(fingerprint).toBe(calendarFingerprint({ appointments, timedBlocks: [], blockouts: [], occurrences: [] }));
      const probe = byTable(calls);
      for (const table of ["appointments", "studio_timed_blocks", "studio_blockouts", "studio_recurring_break_occurrences"]) {
        expect(probe.has(table), `${table} is read by the probe`).toBe(true);
        expect(page.has(table), `${table} is read by the page`).toBe(true);
        const pageFilters = new Set((page.get(table) ?? []).flat());
        const probeFilters = new Set((probe.get(table) ?? []).flat());
        if (table === "appointments") {
          const common = [`eq(studio_id, ${STUDIO})`, `lt(starts_at, ${e})`];
          expect(pageFilters).toEqual(new Set([...common, `gte(starts_at, ${lookback})`, `or(starts_at.gte.${s},ends_at.gt.${s})`]));
          for (const [i, filters] of probe.get(table)!.entries()) {
            expect(filters).toEqual([...common, `gte(starts_at, ${s})`, ...(i ? ["gt(id, grid)"] : [])].sort());
          }
          continue;
        }
        expect([...probeFilters].sort(), `${table} filters (${view})`).toEqual([...pageFilters].sort());
      }
      expect(new Set(probe.keys())).toEqual(new Set(["appointments", "studio_timed_blocks", "studio_blockouts", "studio_recurring_break_occurrences"]));
      for (const c of calls) expect(c.filters).toContain(`eq(studio_id, ${STUDIO})`);
    });
  }
  it("the blockouts read is NOT range-limited (the page loads every blockout of the studio)", async () => {
    await readCalendarFingerprint({ studioId: STUDIO, timezone: TZ, view: "day", anchor: "2026-11-18" });
    const blockouts = calls.find((c) => c.table === "studio_blockouts")!;
    expect(blockouts.filters).toEqual([`eq(studio_id, ${STUDIO})`]);
  });
});
