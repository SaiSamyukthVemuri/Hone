import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const viewer = vi.hoisted(() => ({ role: "practitioner", capacity: true }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }), redirect: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/supabase/queries", async (orig) => ({
  ...(await orig<object>()),
  requirePractitionerWithStudio: async () => ({
    practitioner: { id: "me", role: viewer.role, active: true, display_name: "Mia Sample", color: "blue" },
    studio: { id: "s1", slug: "s", timezone: "UTC", practitioner_capacity_enabled: viewer.capacity },
  }),
}));
const block = (id: string, practitioner_id: string | null, private_note: string) => ({
  id, practitioner_id, private_note, studio_id: "s1", category: "personal", updated_at: "2099-01-01T00:00:00Z",
  starts_at: "2099-01-02T10:00:00Z", ends_at: "2099-01-02T11:00:00Z",
});
const loads = vi.hoisted(() => ({ scope: null as unknown }));
vi.mock("@/lib/booking/practitioner-availability", async (orig) => ({
  ...(await orig<object>()),
  loadScopedAvailability: async (_c: unknown, _s: string, scope: unknown) => {
    loads.scope = scope;
    return { week: [0, 1, 2, 3, 4, 5, 6].map((day_of_week) => ({ day_of_week, is_open: false, open_time: null, close_time: null, source: "studio_default", hasCustom: false })), overrides: [] };
  },
}));
vi.mock("@/lib/booking/scoped-unavailability", async (orig) => ({
  ...(await orig<object>()),
  getScopedUpcomingTimedBlocksSafe: async () => [block("b1", "me", "my dentist"), block("b2", null, "whole studio")],
}));
import AvailabilitySettingsPage from "@/app/(app)/settings/availability/page";
import { matchNavEntries } from "@/lib/search/navigation-registry";
import { resolveSettingsNavWithReachable } from "@/lib/settings/nav";
import { SETTINGS_NAV } from "@/lib/settings/nav-registry";
import { TimedBlockEditDrawer } from "@/app/(app)/calendar/TimedBlockEditDrawer";

const html = async (practitioner?: string) =>
  renderToStaticMarkup((await AvailabilitySettingsPage({ searchParams: Promise.resolve({ practitioner }) })) as ReactElement);
beforeEach(() => Object.assign(viewer, { role: "practitioner", capacity: true }));

describe("Availability for a practitioner", () => {
  it("shows only their own schedule, whatever the address asks for, and no studio-wide control", async () => {
    const page = await html("colleague");
    expect(loads.scope).toEqual({ kind: "practitioner", practitionerId: "me" });
    expect(page).toContain("Mia Sample");
    expect(page).toContain("my dentist");
    expect(page).not.toMatch(/whole studio|Studio default<|Applies to|Repeating breaks|Blocked time|owner-only-denied/);
  });
  it("stays owner-only when the studio does not use separate schedules", async () => {
    viewer.capacity = false;
    expect(await html()).toContain("owner-only-denied");
  });
  it.each([
    ["practitioner", true, true],
    ["practitioner", false, false],
    ["owner", false, true],
  ] as const)("Settings link: %s, separate schedules %s, shown %s", async (role, capacity, shown) => {
    const entries = SETTINGS_NAV.filter((e) => e.id === "availability");
    const studio = { id: "s1", practitioner_capacity_enabled: capacity } as never;
    const { items, reachable } = await resolveSettingsNavWithReachable(entries, { role, studio });
    expect([items.length, reachable.length]).toEqual([shown ? 1 : 0, 0]);
  });
});

describe("searching for your own hours", () => {
  const find = (query: string, isOwner: boolean, separateSchedules: boolean) =>
    matchNavEntries(query, { isOwner, separateSchedules, googleCalendarEnabled: false }).map((m) => m.entry.title);
  it.each(["my hours", "day off", "time off", "block time"])("%s finds the page for a practitioner only where separate schedules are on", (query) => {
    expect(find(query, false, true)).toContain("Your hours and time off");
    expect(find(query, false, false)).toEqual([]);
    expect(find(query, true, true)).not.toContain("Your hours and time off");
  });
});

describe("a block opened in the calendar", () => {
  const drawer = (canEdit: boolean) =>
    renderToStaticMarkup(createElement(TimedBlockEditDrawer, { block: block("b1", "me", "x") as never, canEdit, studioTimezone: "UTC", timeFormat: "12h", onClose: () => {} }));
  it("can be edited by the person it belongs to, and only read by others", () => {
    expect(drawer(true)).toContain('type="date"');
    expect(drawer(false)).not.toContain('type="date"');
    expect(drawer(false)).toContain("Only the studio owner can edit or remove this block");
  });
});
