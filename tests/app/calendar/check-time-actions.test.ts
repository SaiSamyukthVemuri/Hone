import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const { requestClient, current } = vi.hoisted(() => ({ requestClient: vi.fn(), current: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: requestClient }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: current }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => { throw new Error("Checking a time must use the request's RLS client"); },
}));
import { checkCalendarTimeAction } from "@/app/(app)/calendar/check-time-actions";
import { fetchSlotsForClientBookingAction } from "@/app/(app)/clients/[id]/booking-actions";

const studio = {
  id: "home", timezone: "America/Toronto", buffer_minutes: 15, default_appointment_duration_minutes: 60,
  practitioner_capacity_enabled: true, practitioner_capacity_booking_enabled: true,
};
const owner = { id: "owner", active: true, role: "owner" };
const WEDNESDAY = "2026-11-25";
const ask = { serviceId: "svc", practitionerId: "maya", date: WEDNESDAY, localTime: "13:30" };
const tables: Record<string, Record<string, unknown>[]> = {};
const reads: string[] = [];
let broken: string | undefined;

function fixtureClient() {
  return createSupabaseClient("https://studio.example", "test", { global: { fetch: async (request, init) => {
    const url = new URL(String(request));
    const table = url.pathname.split("/").at(-1)!;
    reads.push(table);
    if (table === broken) return Response.json({ message: "private diagnostic", code: "42501" }, { status: 403 });
    let rows = tables[table] ?? [];
    for (const [column, filter] of url.searchParams) {
      if (["select", "order", "offset", "limit"].includes(column)) continue;
      const dot = filter.indexOf(".");
      const value = filter.slice(dot + 1);
      const keep: Record<string, (actual: string) => boolean> = {
        eq: (a) => a === value, is: (a) => a === value, lt: (a) => a < value, gt: (a) => a > value, gte: (a) => a >= value, lte: (a) => a <= value,
      };
      rows = rows.filter((row) => keep[filter.slice(0, dot)]!(String(row[column] ?? null)));
    }
    const single = new Headers(init?.headers).get("accept")?.includes("pgrst.object");
    return Response.json(single ? (rows[0] ?? null) : rows);
  } } });
}
const taken = (from: string, to: string, over: Record<string, unknown> = {}) => ({
  studio_id: "home", resource_key: "maya", starts_at: `${WEDNESDAY}T${from}:00.000Z`, ends_at: `${WEDNESDAY}T${to}:00.000Z`,
  source_kind: "appointment", source_id: "private-appointment", client_name: "Private Person", ...over,
});
const titles = async (over: Partial<typeof ask> = {}) => {
  const result = await checkCalendarTimeAction({ ...ask, ...over });
  return result.ok && !result.bookable ? result.reasons.map((r) => r.title) : result;
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-24T17:30:00Z"));
  reads.length = 0;
  broken = undefined;
  current.mockResolvedValue({ practitioner: owner, studio });
  requestClient.mockImplementation(async () => fixtureClient());
  tables.services = [{ id: "svc", name: "Electrolysis", studio_id: "home", active: true, default_duration_minutes: 45 }];
  tables.practitioners = [["owner", "home", true], ["maya", "home", true], ["gone", "home", false], ["foreign", "away", true]]
    .map(([id, studio_id, active]) => ({ id, display_name: id === "maya" ? "Maya" : id, studio_id, active }));
  tables.service_practitioners = ["owner", "maya"].map((practitioner_id) => ({ studio_id: "home", service_id: "svc", practitioner_id }));
  tables.studio_availability_default = [3, 4].map((day_of_week) => ({
    studio_id: "home", practitioner_id: null, day_of_week, is_open: true, open_time: "12:00", close_time: "16:00",
  }));
  tables.studio_availability_overrides = [];
  tables.studio_calendar_reservations = [taken("18:00", "19:00")];
  tables.studio_blockouts = [];
});
afterEach(() => vi.useRealTimers());

describe("check a calendar time", () => {
  it("explains a taken time and suggests the nearest time the booking panel also lists", async () => {
    const result = await checkCalendarTimeAction(ask);
    expect(result).toMatchObject({
      ok: true, bookable: false, ownerMayOverride: false,
      reasons: [{ title: "Another appointment is here", detail: "This time is taken from 1:00 PM to 2:00 PM." }],
      nearest: { date: WEDNESDAY, localTime: "14:15", practitionerId: "maya", practitionerName: "Maya", serviceId: "svc" },
    });
    const listed = await fetchSlotsForClientBookingAction({ serviceId: "svc", date: WEDNESDAY, practitionerId: "maya" });
    expect(listed.ok && result.ok && !result.bookable && listed.slots.some((s) => s.start === result.nearest!.start)).toBe(true);
  });

  it("never returns who is booked or which appointment it is", async () => {
    const text = JSON.stringify(await checkCalendarTimeAction(ask));
    expect(text).not.toMatch(/private/i);
    expect(text).not.toContain("source");
  });

  it("agrees with the booking panel for every quarter hour of the day", async () => {
    const listed = await fetchSlotsForClientBookingAction({ serviceId: "svc", date: WEDNESDAY, practitionerId: "maya" });
    const offered = new Set(listed.ok ? listed.slots.map((s) => s.start) : []);
    expect(offered.size).toBeGreaterThan(0);
    let bookable = 0;
    for (let minutes = 11 * 60; minutes <= 17 * 60; minutes += 15) {
      const localTime = `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
      const result = await checkCalendarTimeAction({ ...ask, localTime });
      const start = new Date(Date.parse(`${WEDNESDAY}T05:00:00Z`) + minutes * 60_000).toISOString();
      expect(result.ok && result.bookable, localTime).toBe(offered.has(start));
      if (result.ok && result.bookable) bookable++;
    }
    expect(bookable).toBe(offered.size);
  });

  it.each([
    ["11:00", ["Before working hours"], true],
    ["16:15", ["After working hours"], true],
    ["15:30", ["Not enough time before closing"], true],
    ["12:30", ["Runs into another appointment"], false],
    ["14:05", ["Too soon after another appointment"], true],
    ["12:10", ["Too close to another appointment"], true],
    ["14:40", ["Not one of the start times offered"], true],
  ])("at %s says %j", async (localTime, expected, mayOverride) => {
    const result = await checkCalendarTimeAction({ ...ask, localTime });
    expect(result.ok && !result.bookable && result.reasons.map((r) => r.title)).toEqual(expected);
    expect(result.ok && !result.bookable && result.ownerMayOverride).toBe(mayOverride);
  });

  it("states when the clear time ends without promising that a visit can start then", async () => {
    const details = async (localTime: string) => {
      const result = await checkCalendarTimeAction({ ...ask, localTime });
      return result.ok && !result.bookable ? result.reasons.map((r) => r.detail) : [];
    };
    tables.studio_calendar_reservations = [taken("19:30", "20:20")];
    expect(await details("15:25")).toEqual([
      "Electrolysis takes 45 min and would end at 4:10 PM. Maya finishes at 4:00 PM.",
      "It ends at 3:20 PM and time is kept clear until 3:35 PM.",
    ]);
    expect(await titles({ localTime: "15:35" })).toEqual(["Not enough time before closing"]);
    tables.studio_calendar_reservations = [taken("18:00", "19:00"), taken("19:15", "20:00")];
    expect((await details("14:05"))[0]).toBe("It ends at 2:00 PM and time is kept clear until 2:15 PM.");
    expect(await titles({ localTime: "14:15" })).toEqual(["Another appointment is here"]);
  });

  it("gives the engine's own rule for a free time that is not offered", async () => {
    tables.studio_calendar_reservations = [];
    const reasons = async (localTime: string) => {
      const result = await checkCalendarTimeAction({ ...ask, localTime });
      return result.ok && !result.bookable && result.ownerMayOverride && result.reasons;
    };
    expect(await reasons("13:30")).toEqual([{
      title: "Not one of the start times offered",
      detail: "Nothing is booked here. Start times are offered every hour from 12:00 PM, next to anything booked, and at the end of the day.",
    }]);
    expect(await reasons("15:00")).toEqual([{
      title: "Leaves a short gap before closing",
      detail: "This visit would end at 3:45 PM, 15 min before closing, which is too short for another 45 min visit. The start at 3:15 PM is offered instead.",
    }]);
  });

  it("explains breaks, blocked time, closed days and days without hours", async () => {
    tables.studio_calendar_reservations = [taken("18:00", "19:00", { source_kind: "timed_block" })];
    expect(await titles()).toEqual(["Blocked time is here"]);
    tables.studio_calendar_reservations = [taken("18:00", "19:00", { source_kind: "recurring_break_occurrence" })];
    expect(await titles()).toEqual(["A break is here"]);
    expect(await titles({ date: "2026-11-27" })).toEqual(["Maya is not working"]);
    tables.studio_blockouts = [{ studio_id: "home", starts_on: WEDNESDAY, ends_on: WEDNESDAY }];
    expect(await titles()).toEqual(["The studio is closed"]);
  });

  it("looks at the nearest day with times, close to the same clock time, when the day has none", async () => {
    tables.studio_blockouts = [{ studio_id: "home", starts_on: WEDNESDAY, ends_on: WEDNESDAY }];
    tables.studio_calendar_reservations = [];
    const result = await checkCalendarTimeAction(ask);
    expect(result.ok && !result.bookable && result.nearest).toMatchObject({ date: "2026-11-26", localTime: "14:00" });
  });

  it("says how far it looked when there is no time at all, instead of guessing", async () => {
    tables.studio_availability_default = [];
    expect(await checkCalendarTimeAction(ask)).toMatchObject({ ok: true, bookable: false, nearest: null, searchedThrough: "2026-12-23" });
  });

  it("never suggests a time that has passed", async () => {
    vi.setSystemTime(new Date("2026-11-25T19:20:00Z"));
    const result = await checkCalendarTimeAction({ ...ask, localTime: "12:00" });
    expect(result.ok && !result.bookable && result.reasons[0]!.title).toBe("This time has passed");
    expect(result.ok && !result.bookable && Date.parse(result.nearest!.start)).toBeGreaterThan(Date.now());
  });

  it("explains paused bookings and a service the person does not offer, without a suggestion", async () => {
    tables.service_practitioners = [];
    expect(await checkCalendarTimeAction(ask)).toMatchObject({ bookable: false, nearest: null, reasons: [{ title: "Maya does not offer this service" }] });
    current.mockResolvedValue({ practitioner: owner, studio: { ...studio, practitioner_capacity_booking_enabled: false } });
    expect(await titles()).toEqual(["New bookings are paused"]);
  });

  it("uses the one shared calendar when the studio has no separate calendars", async () => {
    current.mockResolvedValue({ practitioner: owner, studio: { ...studio, practitioner_capacity_enabled: false } });
    expect(await titles({ practitionerId: "owner" })).toEqual(["Another appointment is here"]);
    expect(await titles({ practitionerId: "owner", date: "2026-11-27" })).toEqual(["The studio is not open"]);
  });

  it("lets a team member check only their own times, and never offers them the owner's override", async () => {
    current.mockResolvedValue({ practitioner: { id: "maya", active: true, role: "practitioner" }, studio });
    expect(await checkCalendarTimeAction({ ...ask, practitionerId: "owner" })).toEqual({ ok: false, error: "You can only check your own times." });
    expect(reads).toHaveLength(0);
    expect(await checkCalendarTimeAction({ ...ask, localTime: "11:00" })).toMatchObject({ ok: true, bookable: false, ownerMayOverride: false });
  });

  it("reads nothing for an inactive person", async () => {
    current.mockResolvedValue({ practitioner: { ...owner, active: false }, studio });
    expect((await checkCalendarTimeAction(ask)).ok).toBe(false);
    expect(reads).toHaveLength(0);
  });

  it("refuses another studio's practitioner or service before reading any schedule", async () => {
    tables.services.push({ id: "away-svc", name: "Away", studio_id: "away", active: true, default_duration_minutes: 45 });
    for (const over of [{ practitionerId: "foreign" }, { practitionerId: "gone" }, { serviceId: "away-svc" }]) {
      expect((await checkCalendarTimeAction({ ...ask, ...over })).ok).toBe(false);
    }
    expect(reads).not.toContain("studio_calendar_reservations");
  });

  it.each(["services", "service_practitioners", "studio_blockouts", "studio_availability_default", "studio_calendar_reservations"])(
    "says it could not check when %s cannot be read", async (table) => {
      broken = table;
      expect(await checkCalendarTimeAction(ask)).toEqual({ ok: false, error: "Could not check this time. Please try again." });
    });

  it("refuses bad dates and times, and a clock time that the clock change skips", async () => {
    expect((await checkCalendarTimeAction({ ...ask, date: "2026-02-30" })).ok).toBe(false);
    expect((await checkCalendarTimeAction({ ...ask, localTime: "25:00" })).ok).toBe(false);
    expect(await checkCalendarTimeAction({ ...ask, date: "2027-03-14", localTime: "02:30" })).toEqual({
      ok: false, error: "The clocks change that day, so 2:30 AM does not exist. Choose another time.",
    });
    expect(reads).toHaveLength(0);
  });
});
