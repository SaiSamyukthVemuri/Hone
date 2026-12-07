import { describe, expect, it, vi } from "vitest";
import { utcInstantFromLocal } from "@/lib/booking/tz";
const TZ = "America/Toronto";
const soon = new Date(Date.now() + 45 * 24 * 3600 * 1000);
soon.setUTCDate(15);
const DATE = soon.toISOString().slice(0, 10);
const PREV = new Date(soon.getTime() - 24 * 3600 * 1000)
  .toISOString()
  .slice(0, 10);
const at = (hhmm: string) => utcInstantFromLocal(DATE, hhmm, TZ).toISOString();
const PREV_APPT = {
  starts_at: utcInstantFromLocal(PREV, "23:00", TZ).toISOString(),
  ends_at: utcInstantFromLocal(PREV, "23:50", TZ).toISOString(),
  source_kind: "appointment",
  source_id: "appt-prev",
};
const scenario = {
  bufferMinutes: 30,
  endsAtBounds: [] as string[],
};
vi.mock("@/lib/booking/no-preference-slots", () => ({
  narrowToNoPreference: async (_a: unknown, _s: unknown, _v: unknown, _m: unknown, days: Array<{ slots: unknown[] }>) =>
    days.filter((d) => d.slots.length > 0),
}));
vi.mock("@/lib/booking/queries", () => ({
  getStudioBySlug: async () => ({
    id: "studio-1",
    slug: "studio-a",
    timezone: TZ,
    buffer_minutes: scenario.bufferMinutes,
    default_appointment_duration_minutes: 60,
    public_booking_horizon_months: 3,
  }),
}));
vi.mock("@/lib/booking/studio-wide-availability", () => ({
  getStudioWideDefaultsSafe: async () =>
    [0, 1, 2, 3, 4, 5, 6].map((dow) => ({
      day_of_week: dow,
      is_open: true,
      open_time: "00:00",
      close_time: "08:00",
    })),
  getStudioWideOverridesSafe: async () => [],
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from(table: string) {
      const chain: Record<string, unknown> = {};
      const self = () => chain;
      let endsAtGt: string | null = null;
      let startsAtLt: string | null = null;
      const settle = () => {
        if (table === "services") {
          return {
            data: { default_duration_minutes: 60 },
            count: 1,
            error: null,
          };
        }
        if (table === "studio_availability_default") {
          return {
            data: [0, 1, 2, 3, 4, 5, 6].map(() => ({
              is_open: true,
              open_time: "00:00",
              close_time: "08:00",
            })),
            error: null,
          };
        }
        if (table === "studio_blockouts") return { data: [], error: null };
        const rows = [PREV_APPT].filter(
          (r) =>
            (startsAtLt === null || r.starts_at < startsAtLt) &&
            (endsAtGt === null || r.ends_at > endsAtGt),
        );
        return { data: rows, error: null };
      };
      Object.assign(chain, {
        select: self,
        eq: self,
        lte: self,
        gte: self,
        is: self,
        order: self,
        range: () => chain,
        lt: (col: string, v: string) => {
          if (table === "studio_calendar_reservations" && col === "starts_at") {
            startsAtLt = v;
          }
          return chain;
        },
        gt: (col: string, v: string) => {
          if (table === "studio_calendar_reservations" && col === "ends_at") {
            endsAtGt = v;
            scenario.endsAtBounds.push(v);
          }
          return chain;
        },
        maybeSingle: async () => settle(),
        then: (r: (v: unknown) => unknown) => Promise.resolve(settle()).then(r),
      });
      return chain;
    },
  }),
}));
const { fetchPublicSlotsForDates } = await import("@/lib/booking/public-slot-range");
async function run(bufferMinutes: number) {
  scenario.bufferMinutes = bufferMinutes;
  scenario.endsAtBounds.length = 0;
  const out = await fetchPublicSlotsForDates({
    slug: "studio-a",
    serviceId: "svc",
    dates: [DATE],
  });
  return out;
}
const startsFor = (out: unknown): string[] => {
  const r = out as {
    ok?: boolean;
    error?: string;
    skippedOutsideHorizon?: unknown[];
    slots?: Array<{ start: string }>;
  };
  expect(r.error, "the range loader refused before generating slots").toBeUndefined();
  expect(r.ok).toBe(true);
  expect(
    r.skippedOutsideHorizon,
    "the searched date was skipped as outside the horizon — nothing was exercised",
  ).toEqual([]);
  expect(Array.isArray(r.slots), "the result carried no slot list").toBe(true);
  return (r.slots ?? []).map((x) => x.start);
};
describe("WAIT-v4 PR0 · the RANGE loader widens its reservation window too", () => {
  it("asks for reservations from one buffer BEFORE the range start", async () => {
    await run(30);
    const rangeStart = utcInstantFromLocal(DATE, "00:00", TZ);
    const expected = new Date(rangeStart.getTime() - 30 * 60_000).toISOString();
    expect(
      scenario.endsAtBounds,
      "the range loader must widen its ends_at bound by the buffer",
    ).toContain(expected);
    expect(
      scenario.endsAtBounds,
      "the range loader reverted to the un-widened midnight bound",
    ).not.toContain(rangeStart.toISOString());
  });
  it("therefore LOADS the prior appointment and withholds 00:00", async () => {
    const out = await run(30);
    const starts = startsFor(out);
    expect(
      starts,
      "00:00 is protected until 00:20 — the DB refuses it with HB001",
    ).not.toContain(at("00:00"));
    expect(starts[0]).toBe(at("00:20"));
  });
  it("CONTROL — with no buffer the bound is the range start and 00:00 stands", async () => {
    const out = await run(0);
    const rangeStart = utcInstantFromLocal(DATE, "00:00", TZ);
    expect(scenario.endsAtBounds).toContain(rangeStart.toISOString());
    expect(startsFor(out)).toContain(at("00:00"));
  });
});
