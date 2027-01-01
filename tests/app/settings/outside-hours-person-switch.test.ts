// @vitest-environment jsdom
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const save = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({
    practitioner: { id: "owner", role: "owner", active: true },
    studio: { id: "s1", slug: "s", timezone: "UTC", practitioner_capacity_enabled: true },
  }),
}));
vi.mock("@/app/(app)/settings/availability/actions", () => ({ upsertScopedDayDefaultAction: save }));
vi.mock("@/app/(app)/settings/availability/RecurringBreaksSection", () => ({ RecurringBreaksSection: () => null }));
vi.mock("@/app/(app)/settings/availability/TimedBlocksSection", () => ({ TimedBlocksSection: () => null }));
vi.mock("@/lib/booking/scoped-unavailability", async (orig) => ({
  ...(await orig<object>()),
  getScopedUpcomingTimedBlocksSafe: async () => [], getScopedRecurringBreakRulesSafe: async () => [], getPractitionerDirectory: async () => ({ practitionerDirectory: [], selectablePractitioners: [] }),
}));
vi.mock("@/lib/booking/practitioner-availability", async (orig) => ({
  ...(await orig<object>()),
  getActivePractitioners: async () => [{ id: "ana", display_name: "Ana", color: "blue" }, { id: "noor", display_name: "Noor", color: "green" }],
  loadScopedAvailability: async () => ({
    week: [0, 1, 2, 3, 4, 5, 6].map((day_of_week) => ({ day_of_week, is_open: true, open_time: "09:00", close_time: "17:00", source: "practitioner", hasCustom: true })),
    overrides: [],
  }),
}));
import AvailabilitySettingsPage from "@/app/(app)/settings/availability/page";

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const open = async (practitioner: string) => {
  const page = (await AvailabilitySettingsPage({ searchParams: Promise.resolve({ practitioner }) })) as ReactElement;
  await act(async () => root.render(page));
};
const click = (label: string) => act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent === label)!.click());

it("one person's list does not stay on screen under the next person's name", async () => {
  save.mockResolvedValue({ ok: true, outsideHours: { checked: true, visits: [{ id: "v1", when: "Monday", client: "Sky Sample", practitioner: null }] } });
  await open("ana");
  await click("Edit");
  await click("Save");
  expect(host.textContent).toContain("Sky Sample");
  await open("noor");
  expect(host.textContent).toContain("Noor’s weekly hours");
  expect(host.textContent).not.toContain("Sky Sample");
  expect(host.textContent).not.toContain("Ana’s");
});
