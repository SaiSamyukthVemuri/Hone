import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const queries: Array<{ table: string; op: string }> = [];

const scenario = {
  studio: {
    id: "studio-1",
    slug: "studio-a",
    timezone: "America/Toronto",
    buffer_minutes: 0,
    default_appointment_duration_minutes: 60,
    public_booking_horizon_months: 3,
  } as Record<string, unknown> | null,
  activeServices: 1,
  serviceDuration: 60 as number | null,
  defaults: [] as Array<Record<string, unknown>>,
  overrides: [] as Array<Record<string, unknown>>,
  blockouts: [] as Array<Record<string, unknown>>,
  reservations: [] as Array<Record<string, unknown>>,
  blockoutError: null as { code: string } | null,
  reservationError: null as { code: string } | null,
  defaultsThrow: false,
};

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/rate-limit/public", () => ({
  limitPublicSlots: async () => ({ allowed: true }),
  limitPublicBooking: async () => ({ allowed: true }),
  RATE_LIMIT_MESSAGE: "rate-limited",
}));
vi.mock("@/lib/app-origin", () => ({
  getRequiredAppOrigin: () => "https://studio.example.test",
}));
vi.mock("@/lib/booking/queries", () => ({
  getStudioBySlug: async () => scenario.studio,
}));

vi.mock("@/lib/booking/studio-wide-availability", () => ({
  getStudioWideDefaultsSafe: async () => {
    queries.push({ table: "studio_availability_default", op: "bulk" });
    if (scenario.defaultsThrow) {
      throw new Error("availability_read_failed:defaults:42501");
    }
    return scenario.defaults;
  },
  getStudioWideOverridesSafe: async () => {
    queries.push({ table: "studio_availability_overrides", op: "bulk" });
    return scenario.overrides;
  },
}));

vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from(table: string) {
      queries.push({ table, op: "select" });
      const chain: Record<string, unknown> = {};
      const self = () => chain;
      let page: { from: number; to: number } | null = null;
      const settle = () => {
        if (table === "services") {
          return {
            data:
              scenario.serviceDuration === null
                ? null
                : { default_duration_minutes: scenario.serviceDuration },
            count: scenario.activeServices,
            error: null,
          };
        }
        if (table === "studio_availability_default") {
          return { data: scenario.defaults, error: null };
        }
        if (table === "studio_blockouts") {
          return { data: scenario.blockouts, error: scenario.blockoutError };
        }
        if (scenario.reservationError) {
          return { data: null, error: scenario.reservationError };
        }
        const MAX_ROWS = 1000;
        const from = page?.from ?? 0;
        const to = Math.min(page?.to ?? MAX_ROWS - 1, from + MAX_ROWS - 1);
        return { data: scenario.reservations.slice(from, to + 1), error: null };
      };
      Object.assign(chain, {
        select: self, eq: self, lte: self, gte: self, lt: self, gt: self, is: self,
        order: self,
        range: (f: number, t: number) => {
          page = { from: f, to: t };
          return chain;
        },
        maybeSingle: async () => settle(),
        then: (r: (v: unknown) => unknown) => Promise.resolve(settle()).then(r),
      });
      return chain;
    },
  }),
}));

vi.mock("@/lib/email/send-appointment", () => ({
  sendBookingConfirmationToClient: async () => ({ ok: true }),
  sendBookingNotificationToStudio: async () => ({ ok: true }),
}));
vi.mock("@/lib/sms/send-appointment", () => ({
  sendBookingConfirmationSmsToClient: async () => ({ ok: false, skipped: true }),
}));
vi.mock("@/lib/conversion/dispatch", () => ({ dispatchBookingConversion: async () => {} }));
vi.mock("@/lib/analytics/server", () => ({ captureServerEvent: () => {} }));
vi.mock("@/lib/notifications/practitioner-notifications", () => ({
  recordPractitionerNotification: () => {},
}));
vi.mock("@/lib/intake/queries", () => ({
  ensureIntakeForClient: async () => ({ id: "i", url: "https://x/i" }),
}));

const { fetchNextAvailableDateAction } = await import("@/app/book/[slug]/actions");

function openDay(dow: number) {
  return { day_of_week: dow, is_open: true, open_time: "09:00", close_time: "17:00" };
}

function fullDayReservation(dateStr: string) {
  return {
    starts_at: `${dateStr}T04:00:00.000Z`,
    ends_at: `${dateStr}T23:59:00.000Z`,
    source_kind: "appointment",
    source_id: "a1",
  };
}

const CALL = { slug: "studio-a", serviceId: "svc-1" };

function readCount() {
  return queries.length;
}

beforeEach(() => {
  queries.length = 0;
  scenario.studio = {
    id: "studio-1",
    slug: "studio-a",
    timezone: "America/Toronto",
    buffer_minutes: 0,
    default_appointment_duration_minutes: 60,
    public_booking_horizon_months: 3,
  };
  scenario.activeServices = 1;
  scenario.serviceDuration = 60;
  scenario.defaults = [0, 1, 2, 3, 4, 5, 6].map(openDay);
  scenario.overrides = [];
  scenario.blockouts = [];
  scenario.reservations = [];
  scenario.blockoutError = null;
  scenario.reservationError = null;
  scenario.defaultsThrow = false;
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-05T12:00:00.000Z"));
});

describe("BOOK-NEXT-FAST-01: the date it returns", () => {
  it("returns the nearest available date", async () => {
    const r = await fetchNextAvailableDateAction({ ...CALL, fromDate: "2026-10-06" });
    expect(r).toEqual({ ok: true, date: "2026-10-06" });
  });

  it("skips closed weekdays", async () => {
    scenario.defaults = [openDay(3)];
    const r = await fetchNextAvailableDateAction({ ...CALL, fromDate: "2026-10-08" });
    expect(r).toEqual({ ok: true, date: "2026-10-14" });
  });

  it("respects a date override that closes an otherwise-open day", async () => {
    scenario.overrides = [
      { effective_date: "2026-10-06", is_open: false, open_time: null, close_time: null },
    ];
    const r = await fetchNextAvailableDateAction({ ...CALL, fromDate: "2026-10-06" });
    expect(r).toEqual({ ok: true, date: "2026-10-07" });
  });

  it("respects a whole-day blockout", async () => {
    scenario.blockouts = [{ starts_on: "2026-10-06", ends_on: "2026-10-07" }];
    const r = await fetchNextAvailableDateAction({ ...CALL, fromDate: "2026-10-06" });
    expect(r).toEqual({ ok: true, date: "2026-10-08" });
  });

  it("respects an occupied reservation", async () => {
    scenario.reservations = [fullDayReservation("2026-10-06")];
    const r = await fetchNextAvailableDateAction({ ...CALL, fromDate: "2026-10-06" });
    expect(r).toEqual({ ok: true, date: "2026-10-07" });
  });

  it("respects the studio buffer", async () => {
    scenario.studio = { ...(scenario.studio as object), buffer_minutes: 30 } as never;
    scenario.reservations = [
      {
        starts_at: "2026-10-06T13:00:00.000Z", // 09:00 EDT
        ends_at: "2026-10-06T18:00:00.000Z", // 14:00 EDT
        source_kind: "appointment",
        source_id: "a1",
      },
      {
        starts_at: "2026-10-06T19:00:00.000Z", // 15:00 EDT
        ends_at: "2026-10-06T21:00:00.000Z", // 17:00 EDT
        source_kind: "appointment",
        source_id: "a2",
      },
    ];
    const r = await fetchNextAvailableDateAction({ ...CALL, fromDate: "2026-10-06" });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.date).not.toBe("2026-10-06");
  });

  it("evaluates the LOCAL weekday for a studio east of UTC+12", async () => {
    scenario.studio = {
      ...(scenario.studio as object),
      timezone: "Pacific/Auckland",
    } as never;
    scenario.defaults = [openDay(1)];
    const r = await fetchNextAvailableDateAction({ ...CALL, fromDate: "2026-10-12" });
    expect(r).toEqual({ ok: true, date: "2026-10-12" });
  });
});

describe("BOOK-NEXT-FAST-01: today, clamping and the horizon edge", () => {
  it("filters today's already-past slots", async () => {
    const early = await fetchNextAvailableDateAction({ ...CALL, fromDate: "2026-10-05" });
    expect(early).toEqual({ ok: true, date: "2026-10-05" });

    vi.setSystemTime(new Date("2026-10-05T22:00:00.000Z"));
    queries.length = 0;
    const late = await fetchNextAvailableDateAction({ ...CALL, fromDate: "2026-10-05" });
    expect(late).toEqual({ ok: true, date: "2026-10-06" });
  });

  it("clamps a fromDate before today up to today", async () => {
    const r = await fetchNextAvailableDateAction({ ...CALL, fromDate: "2020-01-01" });
    expect(r).toEqual({ ok: true, date: "2026-10-05" });
  });

  it("returns null when nothing is open through the whole horizon", async () => {
    scenario.blockouts = [{ starts_on: "2026-10-01", ends_on: "2028-01-01" }];
    const r = await fetchNextAvailableDateAction({ ...CALL, fromDate: "2026-10-06" });
    expect(r).toEqual({ ok: true, date: null });
  });

  it("returns null for a fromDate past the horizon without reading anything", async () => {
    const r = await fetchNextAvailableDateAction({ ...CALL, fromDate: "2030-01-01" });
    expect(r).toEqual({ ok: true, date: null });
  });
});

describe("BOOK-NEXT-FAST-01: a read failure is not an answer", () => {
  it("a failed reservation read does NOT masquerade as no availability", async () => {
    scenario.reservationError = { code: "57014" };
    const r = await fetchNextAvailableDateAction({ ...CALL, fromDate: "2026-10-06" });
    expect(r.ok).toBe(false);
    expect(r).not.toEqual({ ok: true, date: null });
  });

  it("a failed blockout read does NOT masquerade as no availability", async () => {
    scenario.blockoutError = { code: "57014" };
    const r = await fetchNextAvailableDateAction({ ...CALL, fromDate: "2026-10-06" });
    expect(r.ok).toBe(false);
  });

  it("a failed availability read does NOT masquerade as no availability", async () => {
    scenario.defaultsThrow = true;
    const r = await fetchNextAvailableDateAction({ ...CALL, fromDate: "2026-10-06" });
    expect(r.ok).toBe(false);
  });
});

describe("BOOK-NEXT-FAST-01: the read count does not grow with the horizon", () => {
  it("a 12-month empty horizon costs the same reads as a 7-day one", async () => {
    scenario.blockouts = [{ starts_on: "2026-10-01", ends_on: "2028-01-01" }];

    scenario.studio = {
      ...(scenario.studio as object),
      public_booking_horizon_months: 1,
    } as never;
    await fetchNextAvailableDateAction({ ...CALL, fromDate: "2026-10-06" });
    const shortScan = readCount();

    queries.length = 0;
    scenario.studio = {
      ...(scenario.studio as object),
      public_booking_horizon_months: 12,
    } as never;
    const long = await fetchNextAvailableDateAction({ ...CALL, fromDate: "2026-10-06" });
    const longScan = readCount();

    expect(long).toEqual({ ok: true, date: null });
    expect(longScan).toBe(shortScan);
    expect(longScan).toBeLessThanOrEqual(8);
  });

  it("finding a date on day 1 costs the same reads as finding one on day 300", async () => {
    scenario.studio = {
      ...(scenario.studio as object),
      public_booking_horizon_months: 12,
    } as never;

    await fetchNextAvailableDateAction({ ...CALL, fromDate: "2026-10-06" });
    const dense = readCount();

    queries.length = 0;
    scenario.blockouts = [
      { starts_on: "2026-10-01", ends_on: "2027-08-01" },
      { starts_on: "2027-08-03", ends_on: "2028-01-01" },
    ];
    const sparse = await fetchNextAvailableDateAction({ ...CALL, fromDate: "2026-10-06" });
    const sparseCount = readCount();

    expect(sparse).toEqual({ ok: true, date: "2027-08-02" });
    expect(sparseCount).toBe(dense);
  });

  it("never reads a per-date availability table more than once", async () => {
    scenario.studio = {
      ...(scenario.studio as object),
      public_booking_horizon_months: 12,
    } as never;
    scenario.blockouts = [{ starts_on: "2026-10-01", ends_on: "2028-01-01" }];
    await fetchNextAvailableDateAction({ ...CALL, fromDate: "2026-10-06" });

    const byTable = new Map<string, number>();
    for (const q of queries) byTable.set(q.table, (byTable.get(q.table) ?? 0) + 1);

    expect(byTable.get("studio_availability_overrides")).toBe(1);
    expect(byTable.get("studio_blockouts")).toBe(1);
    expect(byTable.get("studio_calendar_reservations")).toBe(1);
    expect(byTable.get("studio_availability_default")).toBe(2);
  });
});

describe("BOOK-NEXT-FAST-01: the early exit is a shortcut, not a different answer", () => {
  it("returns the same first date as a full pass, over a long horizon", async () => {
    const { loadPublicSlotsByDate } = await import("@/lib/booking/public-slot-range");
    const { createAdminClient } = await import("@/lib/supabase/admin-server");

    scenario.studio = {
      ...(scenario.studio as object),
      public_booking_horizon_months: 12,
    } as never;
    scenario.blockouts = [{ starts_on: "2026-10-01", ends_on: "2026-11-15" }];

    const ctx = {
      studioId: "studio-1",
      timezone: "America/Toronto",
      publicBookingHorizonMonths: 12,
      bufferMinutes: 0,
      serviceDurationMinutes: 60,
    };
    const dates: string[] = [];
    let c = "2026-10-06";
    while (c <= "2027-09-01") {
      dates.push(c);
      const d = new Date(`${c}T12:00:00Z`);
      d.setUTCDate(d.getUTCDate() + 1);
      c = d.toISOString().slice(0, 10);
    }
    const now = new Date("2026-10-05T12:00:00.000Z");

    const full = await loadPublicSlotsByDate(createAdminClient(), ctx, dates, now);
    const early = await loadPublicSlotsByDate(createAdminClient(), ctx, dates, now, {
      stopAfterFirstMatch: true,
    });

    expect(full.ok && early.ok).toBe(true);
    if (!full.ok || !early.ok) return;

    expect(early.byDate[0]?.date).toBe(full.byDate[0]?.date);
    expect(early.byDate[0]?.date).toBe("2026-11-16");
    expect(early.byDate).toHaveLength(1);
    expect(full.byDate.length).toBeGreaterThan(1);
    expect(early.byDate[0]?.slots).toEqual(full.byDate[0]?.slots);
  });

  it("the range entry point does NOT take the shortcut", async () => {
    const src = readFileSync(
      join(process.cwd(), "lib/booking/public-slot-range.ts"),
      "utf8",
    );
    const wrapper = src.slice(
      src.indexOf("export async function fetchPublicSlotsForDates"),
      src.indexOf("export type PublicRangeContext"),
    );
    expect(wrapper).not.toContain("stopAfterFirstMatch");
  });
});

describe("BOOK-NEXT-FAST-01: the per-day loop is gone from the source", () => {
  const SRC = readFileSync(
    join(process.cwd(), "app/book/[slug]/actions.ts"),
    "utf8",
  );

  function actionBody(name: string): string {
    const start = SRC.indexOf(`export async function ${name}(`);
    expect(start, `${name} not found`).toBeGreaterThan(-1);
    const after = SRC.slice(start + 1);
    const nextExport = after.indexOf("\nexport ");
    const body = nextExport === -1 ? after : after.slice(0, nextExport);
    return body
      .replace(/^\s*\/\/.*$/gm, "")
      .replace(/\/\*[\s\S]*?\*\//g, "");
  }

  it("fetchNextAvailableDateAction calls no per-day slot loader", () => {
    const body = actionBody("fetchNextAvailableDateAction");
    expect(body).not.toContain("getAvailableSlots");
    expect(body).toContain("loadPublicSlotsByDate");
  });

  it("it awaits nothing inside a loop", () => {
    const body = actionBody("fetchNextAvailableDateAction");
    const loop = body.match(/(for\s*\(|while\s*\()[\s\S]*?\n  \}/);
    expect(loop, "expected the date-building loop to still be present").not.toBeNull();
    expect(loop![0]).not.toContain("await");
  });

  it("the single-date action still uses the day loader — this slice did not widen", () => {
    expect(actionBody("fetchPublicSlotsAction")).toContain("getAvailableSlots");
  });
});
