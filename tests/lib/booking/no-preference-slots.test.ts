import { describe, expect, it } from "vitest";
import { narrowToNoPreference } from "@/lib/booking/no-preference-slots";
import type { Slot } from "@/lib/booking/slots";

// HON-146 (0421): the app keeps exactly the times the database offers for No
// preference, in one read, and a failed read is never an empty day. What the
// database returns is proved in tests/db/no-preference-availability.db.test.ts.

const slot = (iso: string): Slot => ({ start: iso, end: iso, startLabel: iso.slice(11, 16) });

// PostgREST's response cap (supabase/config.toml max_rows), applied the way the
// server applies it: silently, with no error.
const MAX_ROWS = 1000;
type Row = { local_date: string; starts_at: string };
type Call = { fn: string; args: Record<string, unknown>; order: string[]; range: [number, number] | null };

/**
 * A PostgREST-shaped fake: `rpc()` returns a builder that can be ordered and
 * ranged, and every response is capped at MAX_ROWS. `result` answers a
 * failure; `rows` is every row the function would return, in its own order.
 */
function fakeAdmin(result: { data: unknown; error: unknown } | { rows: Row[] }) {
  const calls: Array<Call> = [];
  return {
    calls,
    client: {
      rpc: (fn: string, args: Record<string, unknown>) => {
        const call: Call = { fn, args, order: [], range: null };
        calls.push(call);
        const builder = {
          order(col: string) {
            call.order.push(col);
            return builder;
          },
          range(from: number, to: number) {
            call.range = [from, to];
            return builder;
          },
          then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
            if (!("rows" in result)) return Promise.resolve(result).then(resolve, reject);
            const dates = new Set(args.p_local_dates as string[]);
            let rows = result.rows.filter((r) => dates.has(r.local_date));
            if (call.order.length) {
              rows = [...rows].sort((a, b) =>
                a.local_date === b.local_date ? Date.parse(a.starts_at) - Date.parse(b.starts_at) : a.local_date < b.local_date ? -1 : 1,
              );
            }
            const [from, to] = call.range ?? [0, rows.length - 1];
            const page = rows.slice(from, Math.min(to + 1, from + MAX_ROWS));
            return Promise.resolve({ data: page, error: null }).then(resolve, reject);
          },
        };
        return builder;
      },
    } as never,
  };
}

describe("narrowToNoPreference", () => {
  it("asks once, for the open days only, and keeps the times the database offers (any ISO spelling)", async () => {
    const admin = fakeAdmin({
      data: [
        { local_date: "2026-10-05", starts_at: "2026-10-05T14:00:00+00:00" },
        { local_date: "2026-10-07", starts_at: "2026-10-07T09:00:00+00:00" },
      ],
      error: null,
    });
    const out = await narrowToNoPreference(admin.client, "studio", "service", 30, [
      { date: "2026-10-05", slots: [slot("2026-10-05T13:00:00.000Z"), slot("2026-10-05T14:00:00.000Z")] },
      { date: "2026-10-06", slots: [] },
      { date: "2026-10-07", slots: [slot("2026-10-07T10:00:00.000Z")] },
    ]);
    expect(admin.calls).toEqual([
      {
        fn: "public_no_preference_slot_candidates",
        args: { p_studio_id: "studio", p_service_id: "service", p_local_dates: ["2026-10-05", "2026-10-07"], p_duration_minutes: 30 },
        order: ["local_date", "starts_at"],
        range: [0, MAX_ROWS - 1],
      },
    ]);
    // 13:00 is not offered; 2026-10-07's only slot is not offered, so the day is gone.
    expect(out).toEqual([{ date: "2026-10-05", slots: [slot("2026-10-05T14:00:00.000Z")] }]);
  });

  it("a time on another date does not count", async () => {
    const admin = fakeAdmin({ data: [{ local_date: "2026-10-06", starts_at: "2026-10-05T14:00:00Z" }], error: null });
    expect(
      await narrowToNoPreference(admin.client, "s", "v", 30, [{ date: "2026-10-05", slots: [slot("2026-10-05T14:00:00.000Z")] }]),
    ).toEqual([]);
  });

  it("no open day: no read at all", async () => {
    const admin = fakeAdmin({ data: [], error: null });
    expect(await narrowToNoPreference(admin.client, "s", "v", 30, [{ date: "2026-10-05", slots: [] }])).toEqual([]);
    expect(admin.calls).toEqual([]);
  });

  // Codex P2 on #1994. PostgREST caps a response at max_rows (1000) and says
  // nothing when it does. A 365-day invitation window has more candidates than
  // that, so a single read dropped every time after roughly day 125 and those
  // days showed no times. Every candidate the database offers must come back,
  // however long the window.
  it("a window with more than max_rows candidates keeps every day's times", async () => {
    const DAYS = 365;
    const PER_DAY = 6;
    const days: Array<{ date: string; slots: Slot[] }> = [];
    const rows: Row[] = [];
    for (let i = 0; i < DAYS; i++) {
      const date = new Date(Date.UTC(2027, 0, 1 + i)).toISOString().slice(0, 10);
      const slots = Array.from({ length: PER_DAY + 1 }, (_, h) => slot(`${date}T${String(9 + h).padStart(2, "0")}:00:00.000Z`));
      days.push({ date, slots });
      // The database offers all but the last slot of each day.
      for (const s of slots.slice(0, PER_DAY)) rows.push({ local_date: date, starts_at: s.start.replace(".000Z", "+00:00") });
    }
    expect(rows.length).toBeGreaterThan(2 * MAX_ROWS);
    const admin = fakeAdmin({ rows });
    const out = await narrowToNoPreference(admin.client, "s", "v", 30, days);
    expect(out).toHaveLength(DAYS);
    expect(out.every((d) => d.slots.length === PER_DAY)).toBe(true);
    expect(out[DAYS - 1].date).toBe("2027-12-31");
    // Every request is ordered on a total order and asks for no more than the server's cap.
    for (const c of admin.calls) {
      expect(c.order).toEqual(["local_date", "starts_at"]);
      expect(c.range).not.toBeNull();
      expect(c.range![1] - c.range![0] + 1).toBeLessThanOrEqual(MAX_ROWS);
    }
  });

  it("one short window that alone exceeds max_rows is paged, not truncated", async () => {
    const date = "2027-03-01";
    const slots: Slot[] = Array.from({ length: 1200 }, (_, m) => slot(new Date(Date.parse(`${date}T00:00:00.000Z`) + m * 60_000).toISOString()));
    const admin = fakeAdmin({ rows: slots.map((s) => ({ local_date: date, starts_at: s.start })) });
    const out = await narrowToNoPreference(admin.client, "s", "v", 30, [{ date, slots }]);
    expect(out).toEqual([{ date, slots }]);
    expect(admin.calls.length).toBeGreaterThan(1);
  });

  it.each([
    ["an error", { data: null, error: { code: "42883" } }],
    ["no rows array", { data: null, error: null }],
  ])("a failed read (%s) throws availability_read_failed, never an empty day", async (_label, result) => {
    const admin = fakeAdmin(result);
    await expect(
      narrowToNoPreference(admin.client, "s", "v", 30, [{ date: "2026-10-05", slots: [slot("2026-10-05T14:00:00.000Z")] }]),
    ).rejects.toThrow(/^availability_read_failed:/);
  });
});
