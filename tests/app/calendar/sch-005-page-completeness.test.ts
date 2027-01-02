import { beforeEach, describe, expect, it, vi } from "vitest";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import type { Service } from "@/lib/types/database";

// SCH-005 at the PAGE level. The loader (getAppointmentsForRange) is proved in
// tests/lib/booking/calendar-color-migration-order.test.ts: it pages past the
// API's 1000-row ceiling and refuses a partial range. Two things were not
// pinned: that the real week and month views HAND every loaded appointment to
// their children (nothing in the page re-caps or truncates), and that a failed
// read makes the page throw, so the app's error boundary renders, instead of
// the page catching it and drawing an empty calendar. The boundary's own
// render is covered by tests/app/reliability/authenticated-error-boundary.test.ts.
// Synthetic ids only; the loader is faked, the real page runs.

const state = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown>>,
  getActiveServices: vi.fn<() => Promise<Service[]>>().mockResolvedValue([]),
  fail: false,
  team: false,
  role: "owner" as "owner" | "practitioner",
  calls: [] as Array<[string, string]>,
}));

vi.mock("@/lib/appointments/review-link", () => ({ shouldShowReviewLink: async () => false }));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({
    practitioner: { id: state.role === "owner" ? "p-owner" : "p-member", role: state.role, display_name: "Viewer" },
    studio: { id: "studio-1", timezone: "America/Toronto", practitioner_capacity_enabled: state.team },
  }),
  getClientsForStudio: async () => [],
  getPractitionersForStudio: async () => state.team ? [
    { id: "p-owner", display_name: "Owner" }, { id: "p-member", display_name: "Member" },
  ] : [],
}));

vi.mock("@/lib/booking/queries", () => ({
  getActiveServices: state.getActiveServices,
  getAppointmentsForRange: async (_studio: string, start: string, end: string) => {
    state.calls.push([start, end]);
    if (state.fail) throw new Error("Failed to load appointments");
    return state.rows.filter((r) => (r.starts_at as string) >= start && (r.starts_at as string) < end);
  },
  getAvailabilityDefaults: async () => [],
  getBlockouts: async () => [],
  getOverridesForRange: async () => [],
  getRecurringBreakOccurrencesForRange: async () => [],
  getTimedBlocksForRange: async () => [],
}));

const { default: CalendarPage } = await import("@/app/(app)/calendar/page");
const { DayColumn } = await import("@/app/(app)/calendar/DayColumn");
const { CalendarMobileDayView } = await import("@/app/(app)/calendar/CalendarMobileDayView");
const { CalendarOpeningBooking } = await import("@/app/(app)/calendar/CalendarOpeningPreview");
const { CalendarSidebar } = await import("@/app/(app)/calendar/CalendarSidebar");
const { MonthView } = await import("@/app/(app)/calendar/MonthView");

const { PractitionerWeek } = await import("@/app/(app)/calendar/PractitionerWeek");

type Props = Record<string, unknown>;

// Visit every element the page itself returned (children are not rendered).
function elements(node: ReactNode, out: ReactElement<Props>[] = []): ReactElement<Props>[] {
  if (node === null || node === undefined || typeof node === "boolean") return out;
  if (Array.isArray(node)) { node.forEach((n) => elements(n, out)); return out; }
  if (isValidElement(node)) {
    out.push(node as ReactElement<Props>);
    elements((node.props as { children?: ReactNode }).children, out);
  }
  return out;
}

function appt(i: number, startsAt: string, status = "confirmed") {
  return {
    id: `a-${String(i).padStart(5, "0")}`, studio_id: "studio-1", status,
    starts_at: startsAt, ends_at: new Date(Date.parse(startsAt) + 3_600_000).toISOString(),
    practitioner_id: "p-owner", practitioner: { id: "p-owner", color: "blue" },
    client: { id: "c-1", name: "Synthetic" }, service: { id: "s-1", name: "Service", modality: "electrolysis", calendar_color: null },
  };
}

// Noon Toronto (16:00Z) on the given October 2026 days, so no row sits near a
// local-date boundary.
const at = (day: number) => `2026-10-${String(day).padStart(2, "0")}T16:00:00Z`;

beforeEach(() => {
  state.rows = []; state.fail = false; state.calls = []; state.team = false; state.role = "owner";
});

describe("calendar service menus", () => {
  const menu = [
    { id: "laser", name: "Upper lip", modality: "laser", sort_order: 10, default_duration_minutes: 20, price_cents: 4599 },
    { id: "long", name: "Electrolysis 45", modality: "electrolysis", sort_order: 20, default_duration_minutes: 45, price_cents: 8000 },
    { id: "short", name: "Short visit", modality: "electrolysis", sort_order: 20, default_duration_minutes: 15, price_cents: 0 },
    { id: "consult", name: "Initial consultation", modality: null, sort_order: 30, default_duration_minutes: 30, price_cents: null },
    { id: "last", name: "Follow-up", modality: "electrolysis", sort_order: 40, default_duration_minutes: 10, price_cents: 1500 },
  ];

  it.each(["week", "day", "month"])("%s keeps Find Time separate and shares one menu across Quick Book entry points", async view => {
    state.team = true;
    state.getActiveServices.mockResolvedValueOnce(menu.map(item => ({
      ...item, studio_id: "studio-1", active: true, calendar_color: "blue",
      description: "Synthetic description", pre_care_instructions: "Synthetic pre-care",
      created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-02T00:00:00Z",
    })));
    const tree = elements(await CalendarPage({
      searchParams: Promise.resolve({ view, day: "2026-10-19", layout: "grid" }),
    }));
    expect(state.getActiveServices).toHaveBeenLastCalledWith("studio-1", "calendar");
    const sidebar = tree.find(el => el.type === CalendarSidebar);
    expect(sidebar?.props.findTime).toHaveProperty("services",
      menu.map(({ id, name, default_duration_minutes }) => ({ id, name, default_duration_minutes })),
    );
    const openings = tree.filter(el => el.type === CalendarOpeningBooking);
    const columns = tree.filter(el => el.type === DayColumn);
    const mobile = tree.filter(el => el.type === CalendarMobileDayView);
    if (view === "month") {
      expect([...openings, ...columns, ...mobile]).toHaveLength(0);
      return;
    }
    expect(openings).toHaveLength(1);
    expect(columns).toHaveLength(view === "week" ? 7 : 2);
    expect(mobile).toHaveLength(view === "week" ? 1 : 0);
    const services = openings[0].props.services;
    expect(services).toStrictEqual(menu);
    for (const consumer of [...columns, ...mobile]) expect(consumer.props.services).toBe(services);
  });

  it.each(["week", "day", "month"])("%s offers a staff-only service to staff and marks it", async view => {
    state.team = true;
    const staffOnly = { ...menu[2], id: "private", name: "Private visit", staff_booking: "enabled" };
    state.getActiveServices.mockResolvedValueOnce([menu[2], staffOnly] as Service[]);
    const tree = elements(await CalendarPage({
      searchParams: Promise.resolve({ view, day: "2026-10-19", layout: "grid" }),
    }));
    const findTime = tree.find(el => el.type === CalendarSidebar)?.props.findTime as { services: { name: string }[] };
    expect(findTime.services.map(service => service.name)).toEqual(["Short visit", "Private visit · Staff only"]);
    const openings = tree.filter(el => el.type === CalendarOpeningBooking);
    expect(openings).toHaveLength(view === "month" ? 0 : 1);
    for (const opening of openings) expect(opening.props.services).toStrictEqual([menu[2], staffOnly]);
  });
});

describe("calendar month links", () => {
  it.each([
    { month: "2026-03", day: "2026-03-18", start: "2026-03-01T05:00:00.000Z", end: "2026-04-01T04:00:00.000Z" },
    { month: "2026-12", day: "2026-12-31", start: "2026-12-01T05:00:00.000Z", end: "2027-01-01T05:00:00.000Z" },
    { month: "2028-02-29", day: "2028-02-29", start: "2028-02-01T05:00:00.000Z", end: "2028-03-01T05:00:00.000Z" },
  ])("loads the local range for $month and preserves the selected day", async ({ month, day, start, end }) => {
    const tree = elements(await CalendarPage({ searchParams: Promise.resolve({ view: "month", month, day }) }));
    const anchor = start.slice(0, 10);
    expect(state.calls).toContainEqual([start, end]);
    expect(tree.find(el => el.type === MonthView)?.props).toMatchObject({ monthAnchor: anchor, selectedDate: day });
    expect(tree.find(el => el.props.monthHref)?.props.monthHref).toBe(`/calendar?view=month&month=${anchor}&day=${day}&people=none`);
  });

  it.each([
    { month: undefined }, { month: "" }, { month: "2026-3" }, { month: "2026-13" },
    { month: "2026-02-29" }, { month: "2026-04-31" }, { month: ["2026-03", "2026-12"] },
  ])("falls back to the studio's current month for $month", async ({ month }) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-11-01T02:00:00Z"));
      const tree = elements(await CalendarPage({ searchParams: Promise.resolve({ view: "month", month }) }));
      expect(tree.find(el => el.type === MonthView)?.props).toMatchObject({
        monthAnchor: "2026-10-01", selectedDate: "2026-10-31",
      });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("SCH-005 the real views receive every loaded appointment", () => {
  it("week view: 1,100 appointments in one week all reach the day columns (none re-capped at 1,000)", async () => {
    // Week of Sunday 2026-10-18; spread over the seven days.
    state.rows = Array.from({ length: 1100 }, (_, i) => appt(i, at(18 + (i % 7))));
    const tree = await CalendarPage({ searchParams: Promise.resolve({ week: "2026-10-18" }) });
    const columns = elements(tree as ReactNode).filter((e) => e.type === DayColumn);
    expect(columns).toHaveLength(7);
    const shown = columns.flatMap((c) => c.props.appts as Array<{ id: string }>);
    expect(shown).toHaveLength(1100);
    expect(new Set(shown.map((a) => a.id)).size).toBe(1100);
  });

  it("week view: a cancelled appointment is the only thing left off the grid", async () => {
    state.rows = [appt(0, at(19)), appt(1, at(19), "cancelled"), appt(2, at(20), "completed"), appt(3, at(21), "no_show")];
    const tree = await CalendarPage({ searchParams: Promise.resolve({ week: "2026-10-18" }) });
    const shown = elements(tree as ReactNode).filter((e) => e.type === DayColumn)
      .flatMap((c) => c.props.appts as Array<{ id: string }>);
    expect(shown.map((a) => a.id).sort()).toEqual(["a-00000", "a-00002", "a-00003"]);
  });

  it("month view: 1,100 appointments in one month all reach the month grid", async () => {
    state.rows = Array.from({ length: 1100 }, (_, i) => appt(i, at(1 + (i % 28))));
    const tree = await CalendarPage({ searchParams: Promise.resolve({ view: "month", month: "2026-10-01" }) });
    const [month] = elements(tree as ReactNode).filter((e) => e.type === MonthView);
    expect(month).toBeDefined();
    const byDate = month.props.appointmentsByDate as Map<string, Array<{ id: string }>>;
    const shown = [...byDate.values()].flat();
    expect(shown).toHaveLength(1100);
    expect(new Set(shown.map((a) => a.id)).size).toBe(1100);
  });
});

describe("a calendar address with a date it cannot read still opens the calendar", () => {
  it.each<[Record<string, string | undefined>, Record<string, string | undefined>]>([
    [{ view: "month", month: "2026-10-01", day: "x" }, { view: "month", month: "2026-10-01" }],
    [{ week: "soon" }, {}], [{ week: "2026-02-31" }, {}], [{ day: "soon" }, {}], [{ day: "2026-13-45", week: "" }, {}],
    [{ day: "soon", week: "2026-10-18" }, { week: "2026-10-18" }],
    [{ view: "day", day: "2026-13-45" }, { view: "day" }],
    [{ view: "day", day: ["2026-10-19", "2026-10-20"] as unknown as string }, { view: "day" }],
  ])("%o opens the same dates as %o", async (unreadable, without) => {
    state.team = unreadable.view === "day";
    const loaded = async (params: Record<string, string | undefined>) => {
      state.calls = [];
      await CalendarPage({ searchParams: Promise.resolve(params) });
      return state.calls;
    };
    const expected = await loaded(without);
    expect(expected.length).toBeGreaterThan(0);
    expect(await loaded(unreadable)).toEqual(expected);
  });
});

describe("team Week adapts to the selected practitioners", () => {
  it.each(["owner", "practitioner"] as const)("%s sees both appointments separately in the team overview and only the selected person's visit in a single time grid", async role => {
    state.role = role;
    state.team = true;
    state.rows = [appt(1, at(19)), { ...appt(2, at(19)), practitioner_id: "p-member" }];
    const render = async (people: string, layout?: string) => elements(await CalendarPage({
      searchParams: Promise.resolve({ view: "week", week: "2026-10-18", people, layout }),
    }));
    const team = await render("p-member,p-owner");
    const board = team.find(el => el.type === PractitionerWeek);
    const dayRows = board?.props.days as Array<{ appts: Array<{ id: string }> }>;
    expect(dayRows.flatMap(day => day.appts.map(visit => visit.id))).toEqual(["a-00001", "a-00002"]);

    const single = await render("p-member");
    expect(single.some(el => el.type === PractitionerWeek)).toBe(false);
    const ownGrid = single.filter(el => el.type === DayColumn);
    expect(ownGrid).toHaveLength(7);
    expect(ownGrid.flatMap(day => (day.props.appts as Array<{ id: string }>).map(visit => visit.id))).toEqual(["a-00002"]);

    const explicitGrid = await render("p-member,p-owner", "grid");
    expect(explicitGrid.filter(el => el.type === DayColumn)).toHaveLength(7);
    expect(explicitGrid.some(el => el.type === PractitionerWeek)).toBe(false);
  });
});

describe("SCH-005 a failed read throws to the error boundary, never an empty calendar", () => {
  const cases: Array<[string, Record<string, string>]> = [
    ["week", { week: "2026-10-18" }],
    ["month", { view: "month", month: "2026-10-01" }],
  ];

  it.each(cases)("%s view: the page rejects and returns no tree", async (_view, search) => {
    state.rows = [appt(0, at(19))];
    state.fail = true;
    await expect(CalendarPage({ searchParams: Promise.resolve(search) })).rejects.toThrow("Failed to load appointments");
    expect(state.calls.length).toBeGreaterThan(0);
  });

  it.each(cases)("%s view control: the same page renders normally when the read succeeds", async (_view, search) => {
    state.rows = [appt(0, at(19))];
    const tree = await CalendarPage({ searchParams: Promise.resolve(search) });
    expect(isValidElement(tree)).toBe(true);
  });
});
