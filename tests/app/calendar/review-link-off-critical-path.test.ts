import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import * as source from "@/lib/calendar/rebook-source";
const state = vi.hoisted(() => ({
  role: "owner" as "owner" | "practitioner",
  order: [] as string[],
  capacity: false,
  roster: vi.fn<(studioId: string) => Promise<Array<{ id: string; display_name: string }>>>(),
  clientError: false,
  visit: vi.fn(),
  next: vi.fn(),
  release: null as null | ((v: boolean | Error) => void),
  checkCalls: 0,
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: () => ({
      select() { return this; },
      eq() { return this; },
      maybeSingle: state.visit,
    }),
  }),
}));
vi.mock("@/lib/dashboard/next-visit-for-roster", () => ({ getNextVisitsForRoster: state.next }));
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
    id, client_id: "c", service_id: "s", practitioner_id: "p-owner",
    starts_at: "2030-01-16T01:00:00Z", ends_at: "2030-01-16T01:30:00Z",
    client: { name: "Client", archived_at: null },
  };
  beforeEach(() => {
    state.role = "practitioner";
    state.visit.mockReset().mockResolvedValue({ data: visit, error: null });
    state.next.mockReset().mockResolvedValue(new Map());
  });
  afterEach(() => { vi.restoreAllMocks(); });
  it.each(["day", "week", "month"])("starts the %s rebooking lookup alongside the range", async view => {
    state.roster.mockResolvedValue([{ id: "p-owner", display_name: "Owner" }]);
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
  it.each(["day", "week", "month"])("loads the %s grid while the next visit is pending", async view => {
    state.roster.mockResolvedValue([{ id: "p-owner", display_name: "Owner" }]);
    vi.spyOn(source, "getCalendarRebookSource").mockResolvedValue(null);
    const next = Promise.withResolvers<Map<string, { starts_at: string }>>();
    state.next.mockReturnValue(next.promise);
    const page = CalendarPage({ searchParams: Promise.resolve({ view, rebook: id }) });
    await new Promise(resolve => setImmediate(resolve));
    const gridStarted = state.order.includes("load:appointments");
    next.resolve(new Map([[id, { starts_at: "2030-02-04T01:30:00Z" }]]));
    const tree = await page;
    expect(gridStarted).toBe(true);
    expect(tree.props.rebook).toMatchObject({ appointmentId: id, next: { day: "2030-02-03" } });
  });
  it("keeps overlapping requests for the same visit separate when the older label fails last", async () => {
    vi.spyOn(source, "getCalendarRebookSource").mockResolvedValue(null);
    const first = Promise.withResolvers<never>();
    state.next.mockReturnValueOnce(first.promise);
    const open = () => CalendarPage({ searchParams: Promise.resolve({ view: "week", rebook: id }) });
    const older = open();
    await new Promise(resolve => setImmediate(resolve));
    state.visit.mockResolvedValue({ data: { ...visit, service_id: "edited" }, error: null });
    const newer = await open();
    first.reject(new Error("offline"));
    expect((await older).props.rebook).toMatchObject({ serviceId: "s", next: "unavailable" });
    expect(newer.props.rebook).toMatchObject({ serviceId: "edited", next: null });
  });
  it("keeps a grid failure visible if the next visit also fails", async () => {
    state.clientError = true;
    vi.spyOn(source, "getCalendarRebookSource").mockResolvedValue(null);
    const next = Promise.withResolvers<never>();
    state.next.mockReturnValue(next.promise);
    const page = CalendarPage({ searchParams: Promise.resolve({ rebook: id }) });
    const failed = expect(page).rejects.toThrow("Clients unavailable");
    await new Promise(resolve => setImmediate(resolve));
    next.reject(new Error("offline"));
    await failed;
  });
  it("does not start grid or next visit reads when the source fails", async () => {
    state.visit.mockResolvedValue({ data: null, error: { code: "XX000" } });
    const lookup = vi.spyOn(source, "getCalendarRebookSource");
    await expect(CalendarPage({ searchParams: Promise.resolve({ rebook: id }) })).rejects.toThrow("db_error:XX000");
    expect(state.next).not.toHaveBeenCalled();
    expect(lookup).not.toHaveBeenCalled();
    expect(state.roster).not.toHaveBeenCalled();
    expect(state.order).toEqual([]);
  });
  it("still redirects an empty day view before looking up the rebooking source", async () => {
    const lookup = vi.spyOn(source, "getCalendarRebookSource");
    await expect(CalendarPage({ searchParams: Promise.resolve({ view: "day", rebook: id }) })).rejects.toThrow("NEXT_REDIRECT");
    expect(lookup).not.toHaveBeenCalled();
  });
  it.each([
    { reason: "invalid", rebook: "bad-id", data: visit },
    { reason: "missing", rebook: id, data: null },
    { reason: "archived", rebook: id, data: { ...visit, client: { ...visit.client, archived_at: "2030-01-17" } } },
  ])("does not load the calendar for a $reason origin", async ({ rebook, data }) => {
    state.visit.mockResolvedValue({ data, error: null });
    const lookup = vi.spyOn(source, "getCalendarRebookSource");
    await CalendarPage({ searchParams: Promise.resolve({ rebook }) });
    expect(state.next).not.toHaveBeenCalled();
    expect(lookup).not.toHaveBeenCalled();
    expect(state.roster).not.toHaveBeenCalled();
    expect(state.order).toEqual([]);
  });
});
const views: Array<[string, Record<string, string>]> = [
  ["week", { week: "2026-10-18" }],
  ["month", { view: "month", month: "2026-10-01" }],
];
describe("V-1b A: the review-link check is off the Calendar's critical path", () => {
  it.each(views)("%s view: the loads run while the check is still pending, and the page waits for it only to draw the toolbar", async (_v, search) => {
    let done = false;
    const page = CalendarPage({ searchParams: Promise.resolve(search) }).then((t) => ((done = true), t));
    await tick();
    expect(state.order[0]).toBe("check:start");
    expect(state.order).toContain("load:appointments");
    expect(done).toBe(false);
    state.release!(true);
    expect(hrefOf(await page)).toBe("/calendar/check-practitioner");
  });
  it.each(views)("%s view: a hidden answer gives no link; a thrown check fails toward SHOWING", async (_v, search) => {
    const hidden = CalendarPage({ searchParams: Promise.resolve(search) });
    await tick();
    state.release!(false);
    expect(hrefOf(await hidden)).toBeUndefined();
    state.order = [];
    const failed = CalendarPage({ searchParams: Promise.resolve(search) });
    await tick();
    state.release!(new Error("read failed"));
    expect(hrefOf(await failed)).toBe("/calendar/check-practitioner");
  });
  it.each(views)("%s view: a non-owner never runs the check and never waits", async (_v, search) => {
    state.role = "practitioner";
    const tree = await CalendarPage({ searchParams: Promise.resolve(search) });
    expect(state.checkCalls).toBe(0);
    expect(hrefOf(tree)).toBeUndefined();
  });
});
