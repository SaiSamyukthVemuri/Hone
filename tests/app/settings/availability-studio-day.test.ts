import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import AvailabilitySettingsPage from "@/app/(app)/settings/availability/page";

const studio = vi.hoisted(() => ({
  id: "studio",
  slug: "synthetic",
  timezone: "America/Toronto",
  practitioner_capacity_enabled: false,
}));

vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({ practitioner: { role: "owner" }, studio }),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://example.test" }));
vi.mock("@/lib/booking/queries", () => ({
  getBlockouts: async () => [
    { id: "a", starts_on: "2026-06-14", ends_on: "2026-06-15", reason: "Ends Monday" },
    { id: "b", starts_on: "2026-06-16", ends_on: "2026-06-17", reason: "Starts Tuesday" },
  ],
}));
vi.mock("@/lib/booking/practitioner-availability", () => ({
  studioWideDefaults: async () => [],
  studioWideOverrides: async (_db: unknown, _id: string, today: string) => [
    { id: "today", effective_date: today, is_open: false },
  ],
  getActivePractitioners: async () => [],
  resolveScope: () => ({ kind: "studio" }),
}));
vi.mock("@/lib/booking/scoped-unavailability", () => ({
  getScopedRecurringBreakRulesSafe: async () => [],
  getScopedUpcomingTimedBlocksSafe: async () => [],
  getPractitionerDirectory: async () => ({ practitionerDirectory: [], selectablePractitioners: [] }),
}));
vi.mock("@/app/(app)/settings/availability/actions", () => ({
  deleteBlockoutAction: vi.fn(),
  deleteOverrideAction: vi.fn(),
}));
vi.mock("@/app/(app)/settings/availability/RecurringBreaksSection", () => ({ RecurringBreaksSection: () => null }));
vi.mock("@/app/(app)/settings/availability/TimedBlocksSection", () => ({ TimedBlocksSection: () => null }));
vi.mock("@/app/(app)/settings/availability/ScopeSelector", () => ({ ScopeSelector: () => null }));
vi.mock("@/app/(app)/settings/availability/PractitionerWeekEditor", () => ({ PractitionerWeekEditor: () => null }));

afterEach(() => { vi.useRealTimers(); });

it.each([false, true])("filters upcoming hours and blockouts by the studio day (capacity %s)", async capacity => {
  studio.practitioner_capacity_enabled = capacity;
  vi.useFakeTimers();
  async function upcoming(timezone: string, now: string) {
    studio.timezone = timezone;
    vi.setSystemTime(new Date(now));
    const html = renderToStaticMarkup(await AvailabilitySettingsPage({}));
    return html.split("Upcoming changes")[1]?.split("</section>")[0];
  }

  const west = await upcoming("America/Toronto", "2026-06-16T03:59:59Z");
  expect(west).toContain("Mon, Jun 15");
  expect(west).toContain("Ends Monday");
  const east = await upcoming("Asia/Tokyo", "2026-06-15T15:00:00Z");
  expect(east).toContain("Tue, Jun 16");
  expect(east).toContain("Starts Tuesday");
  expect(east).not.toContain("Ends Monday");
});
