import { beforeEach, describe, expect, it, vi } from "vitest";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import * as hours from "@/lib/calendar/day-availability";
import { calendarFingerprint } from "@/lib/calendar/change-fingerprint";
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
  blockouts: [] as Array<{ id: string; starts_on: string; ends_on: string; reason: string }>,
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
  getBlockouts: async () => state.blockouts,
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
  state.blockouts = [];
  state.rows = []; state.fail = false; state.calls = []; state.team = false; state.role = "owner";
});

describe("calendar visible work", () => {
  it.each([["week", 7], ["month", 31]] as const)("resolves hours once per %s date and fingerprints all closures", async (view, dates) => {
    state.blockouts = [
      { id: "older", starts_on: "2018-01-01", ends_on: "2019-12-31", reason: "Old" },
      { id: "current", starts_on: "2026-09-30", ends_on: "2026-11-03", reason: "Current" },
    ];
    const resolve = vi.spyOn(hours, "resolveCalendarDayAvailability");
    try {
      const tree = elements(await CalendarPage({ searchParams: Promise.resolve({
        view, month: "2026-10-01", week: "2026-10-18",
      }) }));
      const toolbar = tree.find(el => "changeProbe" in el.props);
      expect(toolbar?.props.changeProbe).toMatchObject({
        fingerprint: calendarFingerprint({ appointments: [], timedBlocks: [], blockouts: state.blockouts, occurrences: [] }),
      });
      if (view === "month") {
        const month = tree.find(el => el.type === MonthView)!;
        const closed = month.props.isClosedDate as (date: string) => boolean;
        const blocked = month.props.blockedByDate as Map<string, { fullDayReason: string }>;
        for (let day = 1; day <= dates; day++) closed(`2026-10-${String(day).padStart(2, "0")}`);
        expect(resolve).toHaveBeenCalledTimes(dates);
        expect(blocked.size).toBe(dates);
        expect(blocked.get("2026-10-31")?.fullDayReason).toBe("Current");
      } else {
        const columns = tree.filter(el => el.type === DayColumn);
        expect(columns.map(el => el.props.blockedReason)).toEqual(Array(dates).fill("Current"));
        expect(resolve).toHaveBeenCalledTimes(dates);
      }
    } finally {
      resolve.mockRestore();
    }
  });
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
