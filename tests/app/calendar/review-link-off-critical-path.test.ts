import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import * as origin from "@/app/(app)/calendar/load-dashboard-rebook";
import * as source from "@/lib/calendar/rebook-source";
const state = vi.hoisted(() => ({
  role: "owner" as "owner" | "practitioner",
  order: [] as string[],
  capacity: false,
  roster: vi.fn<(studioId: string) => Promise<Array<{ id: string; display_name: string }>>>(),
  clientError: false,
  release: null as null | ((v: boolean | Error) => void),
  checkCalls: 0,
}));
vi.mock("@/lib/appointments/review-link", () => ({
  shouldShowReviewLink: () => {
    state.checkCalls++;
    state.order.push("check:start");
    return new Promise<boolean>((resolve, reject) => {
      state.release = (v) => (v instanceof Error ? reject(v) : resolve(v));
    });
  },
}));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({
    practitioner: { id: "p-owner", role: state.role, display_name: "Owner" },
    studio: { id: "studio-1", timezone: "America/Toronto", practitioner_capacity_enabled: state.capacity },
  }),
  getClientsForStudio: async () => {
    state.order.push("clients");
    if (state.clientError) throw new Error("Clients unavailable");
    return [];
  },
  getPractitionersForStudio: state.roster,
}));
vi.mock("@/lib/booking/queries", () => ({
  getActiveServices: async () => (state.order.push("services"), []),
  getAppointmentsForRange: async () => {
    state.order.push("load:appointments");
    await Promise.resolve();
    state.order.push("appointments:ready");
    return [];
  },
  getAvailabilityDefaults: async () => (state.order.push("hours"), []),
  getBlockouts: async () => (state.order.push("blockouts"), []),
  getOverridesForRange: async () => [],
  getRecurringBreakOccurrencesForRange: async () => [],
  getTimedBlocksForRange: async () => [],
}));
const { default: CalendarPage } = await import("@/app/(app)/calendar/page");
type Props = Record<string, unknown>;
function elements(node: ReactNode, out: ReactElement<Props>[] = []): ReactElement<Props>[] {
  if (node === null || node === undefined || typeof node === "boolean") return out;
  if (Array.isArray(node)) { node.forEach((n) => elements(n, out)); return out; }
  if (isValidElement(node)) {
    out.push(node as ReactElement<Props>);
    elements((node.props as { children?: ReactNode }).children, out);
  }
  return out;
}
const hrefOf = (tree: unknown) => elements(tree as ReactNode).find((e) => "reviewAssignmentsHref" in e.props)?.props.reviewAssignmentsHref;
const tick = () => new Promise((r) => setTimeout(r, 25));
beforeEach(() => {
  state.role = "owner";
  state.order = [];
  state.release = null;
  state.checkCalls = 0;
  state.capacity = false;
  state.roster.mockReset().mockResolvedValue([]);
  state.clientError = false;
});
describe("initial Calendar load", () => {
  it.each([
    { count: 1, view: "week" },
    { count: 2, view: "day" },
  ])("uses one roster to open $view and starts independent reads without waiting", async ({ count, view }) => {
    state.role = "practitioner";
    state.capacity = true;
    state.roster.mockImplementation(async () => {
      await Promise.resolve();
      state.order.push("roster:ready");
      return Array.from({ length: count }, (_, i) => ({ id: `p-${i}`, display_name: `Person ${i}` }));
    });
    const tree = await CalendarPage({ searchParams: Promise.resolve({}) });
    expect(elements(tree).find(e => "reviewAssignmentsHref" in e.props)?.props.view).toBe(view);
    expect(state.roster).toHaveBeenCalledTimes(1);
    expect(state.roster).toHaveBeenCalledWith("studio-1");
    const ready = state.order.indexOf("roster:ready");
    expect(state.order.slice(0, ready).sort()).toEqual(["blockouts", "clients", "hours", "services"]);
    expect(state.order.indexOf("load:appointments")).toBeGreaterThan(ready);
  });
  it("still fails the page on a roster read error", async () => {
    state.role = "practitioner";
    state.capacity = true;
    state.roster.mockRejectedValue(new Error("Roster unavailable"));
    await expect(CalendarPage({ searchParams: Promise.resolve({}) })).rejects.toThrow("Roster unavailable");
    expect(state.order).not.toContain("load:appointments");
  });
  it("propagates a failure from a read started alongside the roster", async () => {
    state.role = "practitioner";
    state.capacity = true;
    state.clientError = true;
    await expect(CalendarPage({ searchParams: Promise.resolve({}) })).rejects.toThrow("Clients unavailable");
  });
});
describe("rebooking in Calendar", () => {
  const id = "12345678-1234-4234-8234-123456789012";
  const visit = {
    appointmentId: id, clientId: "c", clientName: "Client", serviceId: "s",
    practitionerId: "p-owner", durationMinutes: 30, dashboardHref: "/dashboard", next: null,
  };
  beforeEach(() => { state.role = "practitioner"; });
  afterEach(() => { vi.restoreAllMocks(); });
  it.each(["day", "week", "month"])("starts the %s rebooking lookup alongside the range", async view => {
    state.roster.mockResolvedValue([{ id: "p-owner", display_name: "Owner" }]);
    vi.spyOn(origin, "loadDashboardRebook").mockResolvedValue(visit);
    const lookup = vi.spyOn(source, "getCalendarRebookSource").mockImplementation(async () => {
      state.order.push("rebook");
      return null;
    });
    await CalendarPage({ searchParams: Promise.resolve({ view, rebook: id }) });
    expect(state.roster).toHaveBeenCalledTimes(1);
    expect(state.order.includes("clients")).toBe(view !== "month");
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(lookup).toHaveBeenCalledWith("studio-1", id);
    expect(state.order.indexOf("rebook")).toBeLessThan(state.order.indexOf("appointments:ready"));
  });
  it("still redirects an empty day view before looking up the rebooking source", async () => {
    vi.spyOn(origin, "loadDashboardRebook").mockResolvedValue(visit);
    const lookup = vi.spyOn(source, "getCalendarRebookSource");
    await expect(CalendarPage({ searchParams: Promise.resolve({ view: "day", rebook: id }) })).rejects.toThrow("NEXT_REDIRECT");
    expect(lookup).not.toHaveBeenCalled();
  });
  it("does not start the lookup or load a calendar when the origin is refused", async () => {
    const lookup = vi.spyOn(source, "getCalendarRebookSource");
    await CalendarPage({ searchParams: Promise.resolve({ rebook: "bad-id" }) });
    expect(lookup).not.toHaveBeenCalled();
    expect(state.roster).not.toHaveBeenCalled();
    expect(state.order).toEqual([]);
  });
});
const views: Array<[string, Record<string, string>]> = [
  ["day", { view: "day", day: "2026-10-18" }],
  ["week", { week: "2026-10-18" }],
  ["month", { view: "month", month: "2026-10-01" }],
];
describe("V-1b A: the review-link check is off the Calendar's critical path", () => {
  beforeEach(() => { state.roster.mockResolvedValue([{ id: "p-owner", display_name: "Owner" }]); });
  it.each(views)("%s view: the grid returns while the owner review link is still pending", async (_v, search) => {
    const tree = await CalendarPage({ searchParams: Promise.resolve(search) });
    expect(state.order[0]).toBe("check:start");
    expect(state.order).toContain("appointments:ready");
    const target = hrefOf(tree);
    expect(target).toBeInstanceOf(Promise);
    state.release!(true);
    expect(await target).toBe("/calendar/check-practitioner");
  });
  it.each(views)("%s view: a hidden answer gives no link; a thrown check fails toward SHOWING", async (_v, search) => {
    const hidden = CalendarPage({ searchParams: Promise.resolve(search) });
    await tick();
    state.release!(false);
    expect(await hrefOf(await hidden)).toBeUndefined();
    state.order = [];
    const failed = CalendarPage({ searchParams: Promise.resolve(search) });
    await tick();
    state.release!(new Error("read failed"));
    expect(await hrefOf(await failed)).toBe("/calendar/check-practitioner");
  });
  it.each(views)("%s view: a non-owner never runs the check and never waits", async (_v, search) => {
    state.role = "practitioner";
    const tree = await CalendarPage({ searchParams: Promise.resolve(search) });
    expect(state.checkCalls).toBe(0);
    expect(hrefOf(tree)).toBeUndefined();
  });
});
