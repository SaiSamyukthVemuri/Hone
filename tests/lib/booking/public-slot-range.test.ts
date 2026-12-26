import { beforeEach, describe, expect, it, vi } from "vitest";
const queries: Array<{ table: string; op: string }> = [];
let blockoutReads = 0;
const scopedFilters: Array<{ table: string; filters: Array<[string, unknown]> }> = [];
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
  defaults: [] as Array<Record<string, unknown>>,
  overrides: [] as Array<Record<string, unknown>>,
  blockouts: [] as Array<Record<string, unknown>>,
  reservations: [] as Array<Record<string, unknown>>,
  blockoutError: null as { code: string } | null,
  reservationError: null as { code: string } | null,
  servicesError: null as { code: string } | null,
  defaultsThrow: false,
  personalDefaults: [] as Array<Record<string, unknown>>,
  personalOverrides: [] as Array<Record<string, unknown>>,
  failedPractitioner: null as string | null,
  availabilityError: null as { code: string } | null,
  practitioners: [] as Array<{ id: string; role: string }>,
  servicePractitioners: [] as Array<{ practitioner_id: string }>,
};
vi.mock("@/lib/booking/queries", () => ({
  getStudioBySlug: async () => scenario.studio,
}));
vi.mock("@/lib/booking/studio-wide-availability", () => ({
  getStudioWideDefaultsSafe: async () => {
    queries.push({ table: "studio_availability_default", op: "bulk" });
    if (scenario.defaultsThrow) throw new Error("availability_read_failed:defaults:42501");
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
      const filters: Array<[string, unknown]> = [];
      scopedFilters.push({ table, filters });
      let page: { from: number; to: number } | null = null;
      let roles: unknown[] = [];
      const settle = () => {
        if (table === "practitioners") {
          return { data: scenario.practitioners.filter((p) => roles.includes(p.role)), error: null };
        }
        if (table === "service_practitioners") return { data: scenario.servicePractitioners, error: null };
        if (table === "services") {
          return scenario.servicesError
            ? { data: null, count: null, error: scenario.servicesError }
            : {
                data: { default_duration_minutes: 60 },
                count: scenario.activeServices,
                error: null,
              };
        }
        if (table.startsWith("studio_availability_") && filters.some(([key]) => key === "practitioner_id")) {
          if (filters.some(([key, value]) => key === "practitioner_id" && value === scenario.failedPractitioner)) {
            return { data: null, error: { code: "42501", message: "PRIVATE_SENTINEL" } };
          }
          const rows = table === "studio_availability_default" ? scenario.personalDefaults : scenario.personalOverrides;
          return { data: rows.filter((row) => filters.every(([key, value]) => row[key] === value)), error: null };
        }
        if (table === "studio_availability_default") {
          if (scenario.availabilityError) return { data: null, error: scenario.availabilityError };
          return { data: scenario.defaults, error: null };
        }
        if (table === "studio_blockouts") {
          blockoutReads++;
          return { data: scenario.blockouts, error: scenario.blockoutError };
        }
        if (scenario.reservationError) {
          return { data: null, error: scenario.reservationError };
        }
        const MAX_ROWS = 1000;
        const from = page?.from ?? 0;
        const to = Math.min(page?.to ?? MAX_ROWS - 1, from + MAX_ROWS - 1);
        const resource = filters.find(([key]) => key === "resource_key")?.[1];
        const rows = resource === undefined ? scenario.reservations : scenario.reservations.filter((row) => row.resource_key === resource);
        return { data: rows.slice(from, to + 1), error: null };
      };
      Object.assign(chain, {
        select: self, eq: (key: string, value: unknown) => { filters.push([key, value]); return chain; }, lte: self, gte: self, lt: self, gt: self, is: self,
        in: (_key: string, values: unknown[]) => { roles = values; return chain; },
        order: self,
        range: (from: number, to: number) => {
          page = { from, to };
          return chain;
        },
        maybeSingle: async () => settle(),
        then: (r: (v: unknown) => unknown) => Promise.resolve(settle()).then(r),
      });
      return chain;
    },
  }),
}));
const { createAdminClient } = await import("@/lib/supabase/admin-server");
const { anyAvailableUnionServiceId, fetchPublicSlotsForDates, loadPublicSlotsByDate } = await import("@/lib/booking/public-slot-range");
const { anyAvailableWithoutHoldServiceId } = await import("@/lib/booking/any-available");
function openDay(dow: number) {
  return { day_of_week: dow, is_open: true, open_time: "09:00", close_time: "17:00" };
}
function range(from: string, to: string): string[] {
  const out: string[] = [];
  let c = from;
  while (c <= to) {
    out.push(c);
    const d = new Date(`${c}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 1);
    c = d.toISOString().slice(0, 10);
  }
  return out;
}
beforeEach(() => {
  blockoutReads = 0;
  queries.length = 0;
  scopedFilters.length = 0;
  scenario.personalDefaults = [];
  scenario.personalOverrides = [];
  scenario.failedPractitioner = null;
  scenario.practitioners = [];
  scenario.servicePractitioners = [];
  scenario.studio = {
    id: "studio-1",
    slug: "studio-a",
    timezone: "America/Toronto",
    buffer_minutes: 0,
    default_appointment_duration_minutes: 60,
    public_booking_horizon_months: 3,
  };
  scenario.activeServices = 1;
  scenario.defaults = [0, 1, 2, 3, 4, 5, 6].map(openDay);
  scenario.overrides = [];
  scenario.blockouts = [];
  scenario.reservations = [];
  scenario.blockoutError = null;
  scenario.reservationError = null;
  scenario.servicesError = null;
  scenario.availabilityError = null;
  scenario.defaultsThrow = false;
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-01T12:00:00.000Z"));
});
describe("the window costs a FIXED number of queries, whatever its length", () => {
  it("does not scale reads with the number of dates", async () => {
    const short = range("2026-10-05", "2026-10-07");
    await fetchPublicSlotsForDates({ slug: "studio-a", serviceId: "svc", dates: short });
    const shortCount = queries.length;
    queries.length = 0;
    const long = range("2026-10-05", "2026-12-20");
    await fetchPublicSlotsForDates({ slug: "studio-a", serviceId: "svc", dates: long });
    const longCount = queries.length;
    expect(longCount).toBe(shortCount);
    expect(longCount).toBeLessThan(10);
  });
  it("reads each input source ONCE", async () => {
    await fetchPublicSlotsForDates({
      slug: "studio-a",
      serviceId: "svc",
      dates: range("2026-10-05", "2026-11-05"),
    });
    for (const table of [
      "studio_blockouts",
      "studio_calendar_reservations",
      "studio_availability_overrides",
    ]) {
      expect(queries.filter((q) => q.table === table), table).toHaveLength(1);
    }
  });
  it("NON-VACUITY — it really did produce slots", async () => {
    const out = await fetchPublicSlotsForDates({
      slug: "studio-a",
      serviceId: "svc",
      dates: range("2026-10-05", "2026-10-07"),
    });
    expect(out.ok).toBe(true);
    if (!out.ok) throw new Error("unreachable");
    expect(out.slots.length).toBeGreaterThan(0);
  });
});
describe("a failed read is reported, never rendered as an empty diary", () => {
  it("propagates a BLOCKOUT read failure", async () => {
    scenario.blockoutError = { code: "42501" };
    const out = await fetchPublicSlotsForDates({
      slug: "studio-a", serviceId: "svc", dates: ["2026-10-05"],
    });
    expect(out.ok).toBe(false);
  });
  it("propagates a RESERVATION read failure", async () => {
    scenario.reservationError = { code: "42501" };
    const out = await fetchPublicSlotsForDates({
      slug: "studio-a", serviceId: "svc", dates: ["2026-10-05"],
    });
    expect(out.ok).toBe(false);
  });
  it("propagates an AVAILABILITY read failure", async () => {
    scenario.defaultsThrow = true;
    const out = await fetchPublicSlotsForDates({
      slug: "studio-a", serviceId: "svc", dates: ["2026-10-05"],
    });
    expect(out.ok).toBe(false);
  });
  it("NON-VACUITY — the same call succeeds with the reads healthy", async () => {
    const out = await fetchPublicSlotsForDates({
      slug: "studio-a", serviceId: "svc", dates: ["2026-10-05"],
    });
    expect(out.ok).toBe(true);
  });
});
describe("the weekday comes from the STUDIO-LOCAL date", () => {
  it("a Monday-only studio east of UTC offers Mondays, not Tuesdays", async () => {
    scenario.studio = {
      id: "studio-1",
      slug: "studio-a",
      timezone: "Pacific/Auckland",
      buffer_minutes: 0,
      default_appointment_duration_minutes: 60,
      public_booking_horizon_months: 3,
    };
    scenario.defaults = [openDay(1)];
    const out = await fetchPublicSlotsForDates({
      slug: "studio-a", serviceId: "svc", dates: ["2026-10-05", "2026-10-06"],
    });
    expect(out.ok).toBe(true);
    if (!out.ok) throw new Error("unreachable");
    const days = new Set(out.slots.map((s) => s.start.slice(0, 10)));
    expect([...days].some((d) => d === "2026-10-04" || d === "2026-10-05")).toBe(true);
    expect(out.slots.length).toBeGreaterThan(0);
  });
  it("skips repeated parsing on unrelated days and blocks both days of an overnight booking", async () => {
    let starts = 0;
    let ends = 0;
    scenario.reservations = [{
      get starts_at() { starts++; return "2026-10-05T13:00:00Z"; },
      get ends_at() { ends++; return "2026-10-06T21:00:00Z"; },
      source_kind: "appointment", source_id: "overnight",
    }];
    const out = await fetchPublicSlotsForDates({
      slug: "studio-a", serviceId: "svc", dates: range("2026-10-05", "2026-10-18"),
    });
    if (!out.ok) throw new Error(out.error);
    expect(out.slots[0]?.start).toBe("2026-10-07T13:00:00.000Z");
    // One range read and at most one for each of the two affected days.
    expect(starts).toBeLessThanOrEqual(3);
    expect(ends).toBeLessThanOrEqual(3);
  });
  it("a blockout covering a date removes it", async () => {
    scenario.blockouts = [{ starts_on: "2026-10-05", ends_on: "2026-10-05" }];
    const out = await fetchPublicSlotsForDates({
      slug: "studio-a", serviceId: "svc", dates: ["2026-10-05"],
    });
    expect(out.ok).toBe(true);
    if (!out.ok) throw new Error("unreachable");
    expect(out.slots).toHaveLength(0);
  });
});
describe("the reservation read is PAGINATED, so it cannot invent availability", () => {
  it("reads past the 1,000-row Data API cap", async () => {
    const dates = range("2026-10-05", "2026-10-09");
    scenario.reservations = Array.from({ length: 1500 }, (_, i) => ({
      starts_at: "2026-10-05T13:00:00.000Z",
      ends_at: "2026-10-05T22:00:00.000Z",
      source_kind: "appointment",
      source_id: `res-${i}`,
    }));
    const out = await fetchPublicSlotsForDates({
      slug: "studio-a", serviceId: "svc", dates,
    });
    expect(out.ok).toBe(true);
    if (!out.ok) throw new Error("unreachable");
    const reservationReads = queries.filter(
      (q) => q.table === "studio_calendar_reservations",
    ).length;
    expect(reservationReads).toBeGreaterThan(1);
  });
  it("a reservation past the cap still blocks its day", async () => {
    const dates = ["2026-10-05", "2026-10-06"];
    scenario.reservations = [
      ...Array.from({ length: 1200 }, (_, i) => ({
        starts_at: "2026-10-05T13:00:00.000Z",
        ends_at: "2026-10-05T22:00:00.000Z",
        source_kind: "appointment",
        source_id: `early-${i}`,
      })),
      {
        starts_at: "2026-10-06T13:00:00.000Z",
        ends_at: "2026-10-06T22:00:00.000Z",
        source_kind: "appointment",
        source_id: "late-blocker",
      },
    ];
    const out = await fetchPublicSlotsForDates({
      slug: "studio-a", serviceId: "svc", dates,
    });
    expect(out.ok).toBe(true);
    if (!out.ok) throw new Error("unreachable");
    const days = new Set(out.slots.map((s) => s.start.slice(0, 10)));
    expect(days.has("2026-10-06")).toBe(false);
  });
  it("NON-VACUITY — that day IS offered when nothing blocks it", async () => {
    const out = await fetchPublicSlotsForDates({
      slug: "studio-a", serviceId: "svc", dates: ["2026-10-06"],
    });
    expect(out.ok).toBe(true);
    if (!out.ok) throw new Error("unreachable");
    expect(out.slots.length).toBeGreaterThan(0);
  });
});
describe("the horizon bounds what is queried at all", () => {
  it("drops dates beyond the studio's booking horizon", async () => {
    const out = await fetchPublicSlotsForDates({
      slug: "studio-a",
      serviceId: "svc",
      dates: ["2026-10-05", "2027-06-30"],
    });
    expect(out.ok).toBe(true);
    if (!out.ok) throw new Error("unreachable");
    expect(out.scanned).toContain("2026-10-05");
    expect(out.skippedOutsideHorizon).toContain("2027-06-30");
  });
});
describe("SCH-003 reschedule range preserves the original appointment timeline", () => {
  const date = "2026-10-05";
  const ctx = {
    studioId: "studio-1", timezone: "America/Toronto", publicBookingHorizonMonths: 3,
    bufferMinutes: 0, serviceDurationMinutes: 60, practitionerCapacityEnabled: true,
    practitionerId: "P", excludeReservation: { sourceKind: "appointment" as const, sourceId: "original" },
  };
  const load = (context = ctx, dates = [date]) => loadPublicSlotsByDate(createAdminClient(), context, dates, new Date());
  const personal = (row: Record<string, unknown>, practitioner_id = "P", studio_id = "studio-1") => ({ ...row, practitioner_id, studio_id });
  it("uses only the original practitioner's hours with studio fallback; constant reads for a longer window", async () => {
    scenario.personalDefaults = [personal({ ...openDay(1), open_time: "11:00", close_time: "12:00" }), personal({ ...openDay(1), is_open: false }, "OTHER"), personal({ ...openDay(1), is_open: false }, "P", "foreign")];
    const out = await load();
    expect(out.ok).toBe(true);
    if (!out.ok) throw new Error("unreachable");
    expect(out.byDate[0]?.slots.map((s) => s.start)).toEqual(["2026-10-05T15:00:00.000Z"]);
    const count = queries.length;
    for (const q of scopedFilters.filter((q) => q.table.startsWith("studio_availability_"))) {
      expect(q.filters).toContainEqual(["studio_id", "studio-1"]);
      expect(q.filters).toContainEqual(["practitioner_id", "P"]);
    }
    queries.length = 0;
    await load(ctx, range(date, "2026-12-20"));
    expect(queries.length).toBe(count);
    expect(count).toBe(6);
  });
  it("preserves global date override ahead of personal weekly defaults, then personal date override ahead of global", async () => {
    scenario.personalDefaults = [personal(openDay(1))];
    scenario.overrides = [{ effective_date: date, is_open: false, open_time: null, close_time: null }];
    expect(await load()).toMatchObject({ ok: true, byDate: [] });
    scenario.personalOverrides = [personal({ effective_date: date, is_open: true, open_time: "11:00", close_time: "12:00" })];
    const out = await load();
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.byDate[0]?.slots.map((s) => s.start)).toEqual(["2026-10-05T15:00:00.000Z"]);
  });
  it("excludes only the original appointment, retains other bookings/blocks, and ignores other practitioner reservations", async () => {
    scenario.defaults = [{ ...openDay(1), close_time: "12:00" }];
    scenario.reservations = [
      { starts_at: "2026-10-05T13:00:00Z", ends_at: "2026-10-05T14:00:00Z", source_kind: "appointment", source_id: "original", resource_key: "P" },
      { starts_at: "2026-10-05T14:00:00Z", ends_at: "2026-10-05T15:00:00Z", source_kind: "appointment", source_id: "other", resource_key: "P" },
      { starts_at: "2026-10-05T15:00:00Z", ends_at: "2026-10-05T16:00:00Z", source_kind: "timed_block", source_id: "original", resource_key: "P" },
      { starts_at: "2026-10-05T13:00:00Z", ends_at: "2026-10-05T16:00:00Z", source_kind: "appointment", source_id: "foreign-timeline", resource_key: "OTHER" },
    ];
    const out = await load();
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.byDate[0]?.slots.map((s) => s.start)).toEqual(["2026-10-05T13:00:00.000Z"]);
    const q = scopedFilters.find((q) => q.table === "studio_calendar_reservations");
    expect(q?.filters).toContainEqual(["studio_id", "studio-1"]);
    expect(q?.filters).toContainEqual(["resource_key", "P"]);
  });
  it("does not consult personal columns when capacity is off", async () => {
    scenario.failedPractitioner = "P";
    const out = await load({ ...ctx, practitionerCapacityEnabled: false });
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.byDate[0]?.slots.length).toBeGreaterThan(0);
    expect(scopedFilters.some((q) => q.filters.some(([key]) => key === "practitioner_id" || key === "resource_key"))).toBe(false);
  });
  it.each([false, true])("keeps public closing-edge packing off with capacity %s", async (practitionerCapacityEnabled) => {
    const out = await load({ ...ctx, serviceDurationMinutes: 45, practitionerCapacityEnabled });
    expect(out.ok).toBe(true);
    if (!out.ok) throw new Error("unreachable");
    const starts = out.byDate[0]?.slots.map((slot) => slot.start);
    expect(starts).toContain("2026-10-05T20:00:00.000Z");
    expect(starts).not.toContain("2026-10-05T20:15:00.000Z");
  });
  it("fails closed without personal row diagnostics instead of falling back to studio hours", async () => {
    scenario.failedPractitioner = "P";
    expect(await load()).toEqual({ ok: false, error: "Availability could not be read." });
  });
});
it("removes held canonical starts without offering the end of a hold as a new start", async () => {
  const date = "2026-10-05";
  scenario.defaults = [{ ...openDay(1), close_time: "12:00" }];
  const context = {
    studioId: "studio-1", timezone: "UTC", publicBookingHorizonMonths: 3,
    bufferMinutes: 0, serviceDurationMinutes: 30,
  };
  const admin = createAdminClient();
  const baseline = await loadPublicSlotsByDate(admin, context, [date]);
  expect(baseline.ok).toBe(true);
  if (!baseline.ok) throw new Error("unreachable");
  const starts = baseline.byDate[0]?.slots.map((slot) => slot.start);
  expect(starts).toEqual(["2026-10-05T09:00:00.000Z", "2026-10-05T10:00:00.000Z", "2026-10-05T11:00:00.000Z"]);

  const busy = await loadPublicSlotsByDate(admin, context, [date], new Date(), {
    blockingHolds: [{
      starts_at: "2026-10-05T09:00:00Z",
      ends_at: "2026-10-05T09:30:00Z",
      source_kind: "booking_hold",
    }],
  });
  expect(busy.ok).toBe(true);
  if (!busy.ok) throw new Error("unreachable");
  expect(busy.byDate[0]?.slots.map((slot) => slot.start)).toEqual(starts?.slice(1));

  const buffered = await loadPublicSlotsByDate(admin, { ...context, bufferMinutes: 15 }, [date], new Date(), {
    blockingHolds: [{
      starts_at: "2026-10-05T10:40:00Z",
      ends_at: "2026-10-05T11:00:00Z",
      source_kind: "booking_hold",
    }],
  });
  expect(buffered.ok).toBe(true);
  if (!buffered.ok) throw new Error("unreachable");
  // The ten o'clock candidate runs until 10:45 with its buffer. The eleven
  // o'clock candidate may start exactly at the end of the hold's buffer.
  expect(buffered.byDate[0]?.slots.map((slot) => slot.start)).toEqual([
    "2026-10-05T09:00:00.000Z", "2026-10-05T11:00:00.000Z",
  ]);
});

describe("a studio with no open weekday is an ANSWER, a failed read is not", () => {
  const dates = range("2026-10-05", "2026-10-07");
  it("every weekday closed, with an active service: not ok, and named as no open days", async () => {
    scenario.defaults = [0, 1, 2, 3, 4, 5, 6].map((d) => ({ day_of_week: d, is_open: false, open_time: null, close_time: null }));
    expect(await fetchPublicSlotsForDates({ slug: "studio-a", serviceId: "svc", dates })).toMatchObject({ ok: false, reason: "no_open_days" });
  });
  it("no availability rows at all, with an active service: the same answer", async () => {
    scenario.defaults = [];
    expect(await fetchPublicSlotsForDates({ slug: "studio-a", serviceId: "svc", dates })).toMatchObject({ ok: false, reason: "no_open_days" });
  });
  it("a day marked open with no hours does not count as open", async () => {
    scenario.defaults = [{ day_of_week: 1, is_open: true, open_time: null, close_time: null }];
    expect(await fetchPublicSlotsForDates({ slug: "studio-a", serviceId: "svc", dates })).toMatchObject({ ok: false, reason: "no_open_days" });
  });
  it("a failed read of the services is a failure with NO reason", async () => {
    scenario.defaults = [];
    scenario.servicesError = { code: "XX000" };
    const r = await fetchPublicSlotsForDates({ slug: "studio-a", serviceId: "svc", dates });
    expect(r.ok).toBe(false);
    expect((r as { reason?: string }).reason).toBeUndefined();
  });
  it("a failed read of the availability, with services OK, is a failure with NO reason (never a zero)", async () => {
    scenario.availabilityError = { code: "XX000" };
    const r = await fetchPublicSlotsForDates({ slug: "studio-a", serviceId: "svc", dates });
    expect(r).toMatchObject({ ok: false });
    expect((r as { reason?: string }).reason).toBeUndefined();
  });
  it("and the fit for that studio is a FAILURE, not zero appointments", async () => {
    scenario.availabilityError = { code: "XX000" };
    const admin = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { slug: "studio-a", timezone: "America/Toronto", buffer_minutes: 0 }, error: null }) }) }) }) } as never;
    const { computeConsultationFit } = await import("@/lib/waitlist/send-time-fit");
    expect(await computeConsultationFit({ admin, studioId: "studio-1", serviceId: "svc", windowDays: 7, allowedWeekdays: null })).toEqual({ ok: false });
  });
  it("no active service is a failure with NO reason, whatever the week", async () => {
    scenario.defaults = [];
    scenario.activeServices = 0;
    const r = await fetchPublicSlotsForDates({ slug: "studio-a", serviceId: "svc", dates });
    expect(r.ok).toBe(false);
    expect((r as { reason?: string }).reason).toBeUndefined();
  });
  it("an unknown studio is a failure with NO reason", async () => {
    scenario.studio = null;
    const r = await fetchPublicSlotsForDates({ slug: "studio-a", serviceId: "svc", dates });
    expect(r.ok).toBe(false);
    expect((r as { reason?: string }).reason).toBeUndefined();
  });
  it("an open week is unaffected", async () => {
    const r = await fetchPublicSlotsForDates({ slug: "studio-a", serviceId: "svc", dates });
    expect(r.ok).toBe(true);
  });
});

describe("Any available at a capacity studio shows the union of eligible practitioners", () => {
  const date = "2026-10-05";
  const ctx = {
    studioId: "studio-1", timezone: "America/Toronto", publicBookingHorizonMonths: 3,
    bufferMinutes: 0, serviceDurationMinutes: 60, practitionerCapacityEnabled: true,
    practitionerId: null, anyAvailableServiceId: "svc-1",
  };
  const personal = (row: Record<string, unknown>, practitioner_id: string) => ({ ...row, practitioner_id, studio_id: "studio-1" });
  const starts = async (context: Record<string, unknown> = ctx) => {
    const out = await loadPublicSlotsByDate(createAdminClient(), context as never, [date], new Date());
    if (!out.ok) throw new Error(out.error);
    return out.byDate[0]?.slots.map((s) => s.start) ?? [];
  };
  beforeEach(() => {
    scenario.defaults = [];
    scenario.overrides = [];
    scenario.reservations = [];
    scenario.practitioners = [{ id: "A", role: "owner" }, { id: "B", role: "practitioner" }, { id: "C", role: "assistant" }];
    scenario.personalDefaults = [
      personal({ ...openDay(1), open_time: "09:00", close_time: "11:00" }, "A"),
      personal({ ...openDay(1), open_time: "14:00", close_time: "15:00" }, "B"),
      personal({ ...openDay(1), open_time: "16:00", close_time: "17:00" }, "C"),
    ];
  });
  it("offers each eligible practitioner's real hours and nothing outside them", async () => {
    expect(await starts()).toEqual(["2026-10-05T13:00:00.000Z", "2026-10-05T14:00:00.000Z", "2026-10-05T18:00:00.000Z"]);
  });
  it("shares only studio reads within one search and sees new closures on the next", async () => {
    expect(await starts()).toHaveLength(3);
    expect(queries.filter((q) => q.op === "bulk")).toHaveLength(2);
    expect(blockoutReads).toBe(1);
    const reservations = scopedFilters.filter((q) => q.table === "studio_calendar_reservations");
    expect(reservations.map((q) => q.filters)).toEqual([
      [["studio_id", "studio-1"], ["resource_key", "A"]],
      [["studio_id", "studio-1"], ["resource_key", "B"]],
    ]);
    scenario.blockouts = [{ starts_on: date, ends_on: date }];
    expect(await starts()).toEqual([]);
    expect(blockoutReads).toBe(2);
    expect(queries.filter((q) => q.op === "bulk")).toHaveLength(4);
  });
  it.each(["studio", "personal", "blockout", "reservation"])(
    "returns no partial union when a %s read fails",
    async (source) => {
      if (source === "studio") scenario.defaultsThrow = true;
      if (source === "personal") scenario.failedPractitioner = "B";
      if (source === "blockout") scenario.blockoutError = { code: "42501" };
      if (source === "reservation") scenario.reservationError = { code: "42501" };
      expect(await loadPublicSlotsByDate(createAdminClient(), ctx, [date])).toEqual({
        ok: false, error: "Availability could not be read.",
      });
    },
  );
  it("drops a time once every eligible practitioner is booked, and keeps it while one is free", async () => {
    scenario.reservations = [{ starts_at: "2026-10-05T18:00:00Z", ends_at: "2026-10-05T19:00:00Z", source_kind: "appointment", source_id: "x", resource_key: "B" }];
    expect(await starts()).toEqual(["2026-10-05T13:00:00.000Z", "2026-10-05T14:00:00.000Z"]);
    scenario.personalDefaults.push(personal({ ...openDay(1), open_time: "14:00", close_time: "15:00" }, "A"));
    expect(await starts()).toContain("2026-10-05T18:00:00.000Z");
  });
  it("limits the union to the practitioners mapped to the service", async () => {
    scenario.servicePractitioners = [{ practitioner_id: "B" }];
    expect(await starts()).toEqual(["2026-10-05T18:00:00.000Z"]);
  });
  it("shows no time when no practitioner is eligible", async () => {
    scenario.practitioners = [];
    expect(await starts()).toEqual([]);
    expect(queries.map((q) => q.table)).toEqual(["practitioners", "service_practitioners"]);
  });
  it("keeps studio-wide hours when capacity is off", async () => {
    scenario.defaults = [openDay(1)];
    expect((await starts({ ...ctx, practitionerCapacityEnabled: false })).length).toBe(8);
    expect(queries.some((q) => q.table === "practitioners")).toBe(false);
  });
});

describe("a chosen practitioner at a studio without capacity mode (individual hours, 0565)", () => {
  const date = "2026-10-05";
  const ctx = {
    studioId: "studio-1", timezone: "America/Toronto", publicBookingHorizonMonths: 3,
    bufferMinutes: 0, serviceDurationMinutes: 60, practitionerCapacityEnabled: false, practitionerId: "A",
  };
  const starts = async (context: Record<string, unknown>) => {
    const out = await loadPublicSlotsByDate(createAdminClient(), context as never, [date], new Date());
    if (!out.ok) throw new Error(out.error);
    return out.byDate[0]?.slots.map((s) => s.start) ?? [];
  };
  beforeEach(() => {
    scenario.defaults = [openDay(1)];
    scenario.overrides = [];
    scenario.personalDefaults = [
      { ...openDay(1), open_time: "10:00", close_time: "13:00", practitioner_id: "A", studio_id: "studio-1" },
    ];
    scenario.reservations = [
      { starts_at: "2026-10-05T15:00:00Z", ends_at: "2026-10-05T16:00:00Z", source_kind: "appointment", source_id: "x", resource_key: "studio-1" },
    ];
  });
  it("switched on: their own hours, and any booking in the studio still blocks the time", async () => {
    expect(await starts({ ...ctx, practitionerHoursEnabled: true })).toEqual(["2026-10-05T14:00:00.000Z", "2026-10-05T16:00:00.000Z"]);
  });
  it("not switched on: the studio's hours, and the saved personal hours are never read", async () => {
    const off = await starts({ ...ctx, practitionerHoursEnabled: false });
    expect(off).toHaveLength(7);
    expect(off).toEqual(await starts({ ...ctx, practitionerId: null }));
    expect(scopedFilters.some(({ filters }) => filters.some(([key]) => key === "practitioner_id"))).toBe(false);
  });
});

describe("the Any available union follows the hold's own capacity-booking switch", () => {
  it("offers the union only when capacity and capacity booking are both on", () => {
    expect(anyAvailableUnionServiceId({ practitioner_capacity_enabled: true, practitioner_capacity_booking_enabled: true }, "svc")).toBe("svc");
    expect(anyAvailableUnionServiceId({ practitioner_capacity_enabled: true, practitioner_capacity_booking_enabled: false }, "svc")).toBeNull();
    expect(anyAvailableUnionServiceId({ practitioner_capacity_enabled: true }, "svc")).toBeNull();
    expect(anyAvailableUnionServiceId({ practitioner_capacity_enabled: false, practitioner_capacity_booking_enabled: true }, "svc")).toBeNull();
  });
});

describe("Any available without capacity mode (HON-146, 0566)", () => {
  const date = "2026-10-05";
  const base = {
    studioId: "studio-1", timezone: "America/Toronto", publicBookingHorizonMonths: 3,
    bufferMinutes: 0, serviceDurationMinutes: 60, practitionerCapacityEnabled: false, practitionerId: null,
  };
  const starts = async (context: Record<string, unknown>) => {
    const out = await loadPublicSlotsByDate(createAdminClient(), { ...base, ...context } as never, [date], new Date());
    if (!out.ok) throw new Error(out.error);
    return out.byDate[0]?.slots.map((s) => s.start) ?? [];
  };
  const context = (studio: Record<string, unknown>) => ({
    practitionerHoursEnabled: studio.practitioner_hours_enabled === true,
    practitionerChoiceEnabled: studio.public_practitioner_choice_enabled === true,
    anyAvailableServiceId: anyAvailableUnionServiceId(studio, "svc-1"),
  });
  const own = (practitioner_id: string, open_time: string, close_time: string) =>
    ({ ...openDay(1), open_time, close_time, practitioner_id, studio_id: "studio-1" });
  beforeEach(() => {
    scenario.defaults = [openDay(1)];
    scenario.overrides = [];
    scenario.practitioners = [{ id: "A", role: "owner" }, { id: "B", role: "practitioner" }];
    scenario.personalDefaults = [{ ...own("A", "09:00", "10:00"), is_open: false }, own("B", "14:00", "16:00")];
    scenario.reservations = [
      { starts_at: "2026-10-05T18:00:00Z", ends_at: "2026-10-05T19:00:00Z", source_kind: "appointment", source_id: "x", resource_key: "studio-1" },
    ];
  });

  it("individual hours on: only times an eligible practitioner can take, and any booking in the studio blocks them", async () => {
    expect(await starts(context({ practitioner_hours_enabled: true }))).toEqual(["2026-10-05T19:00:00.000Z"]);
    scenario.servicePractitioners = [{ practitioner_id: "A" }];
    expect(await starts(context({ practitioner_hours_enabled: true }))).toEqual([]);
  });

  it("choice on with shared hours: the studio's times, unless nobody offers the service", async () => {
    const on = context({ public_practitioner_choice_enabled: true });
    const offered = await starts(on);
    expect(offered).toHaveLength(7);
    expect(queries.filter((q) => q.table === "studio_calendar_reservations")).toHaveLength(1);
    expect(offered).toEqual(await starts(context({})));
    scenario.servicePractitioners = [{ practitioner_id: "someone-inactive" }];
    expect(await starts(on)).toEqual([]);
  });

  it("nothing switched on: the studio's times, and no practitioner is ever read", async () => {
    expect(await starts(context({}))).toHaveLength(7);
    expect(queries.some((q) => q.table === "practitioners" || q.table === "service_practitioners")).toBe(false);
    expect(scopedFilters.some(({ filters }) => filters.some(([key]) => key === "practitioner_id"))).toBe(false);
  });

  it("the switches decide which surfaces follow it, as the booking commands do", () => {
    const hours = { practitioner_hours_enabled: true };
    const choice = { public_practitioner_choice_enabled: true };
    expect([anyAvailableUnionServiceId({}, "svc"), anyAvailableWithoutHoldServiceId({}, "svc")]).toEqual([null, null]);
    expect([anyAvailableUnionServiceId(hours, "svc"), anyAvailableWithoutHoldServiceId(hours, "svc")]).toEqual(["svc", "svc"]);
    expect([anyAvailableUnionServiceId(choice, "svc"), anyAvailableWithoutHoldServiceId(choice, "svc")]).toEqual(["svc", null]);
    const paused = { ...hours, ...choice, practitioner_capacity_enabled: true, practitioner_capacity_booking_enabled: false };
    expect([anyAvailableUnionServiceId(paused, "svc"), anyAvailableWithoutHoldServiceId(paused, "svc")]).toEqual([null, null]);
  });
});
