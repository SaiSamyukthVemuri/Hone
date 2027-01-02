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
vi.mock("@/app/(app)/settings/availability/actions", () => ({ upsertScopedDayDefaultAction: save, upsertScopedOverrideAction: save }));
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
const scrolled = vi.fn();
beforeEach(() => {
  scrolled.mockClear();
  Element.prototype.scrollIntoView = function (this: Element) { scrolled(this.textContent); };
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

const notice = () => host.querySelector('[data-testid="outside-hours"]')!;
const found = { ok: true, outsideHours: { checked: true, visits: [{ id: "v1", when: "Thursday", client: "Sky Sample", practitioner: null }] } };

it("after a date is saved, the notice is with the dates and brought into view", async () => {
  save.mockResolvedValue(found);
  await open("ana");
  const input = host.querySelector<HTMLInputElement>('[aria-label="Override date"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "2027-01-07");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("Save override for Ana");
  const dates = [...host.querySelectorAll("h4")].find((h) => h.textContent === "Date-specific overrides")!.parentElement!;
  expect(dates.contains(notice())).toBe(true);
  expect(scrolled).toHaveBeenLastCalledWith(expect.stringContaining("1 appointment is outside"));
});

it("after a weekday is saved, the notice is with that day and brought into view", async () => {
  save.mockResolvedValue(found);
  await open("ana");
  const saturday = [...host.querySelectorAll("li")].find((li) => li.textContent!.startsWith("Saturday"))!;
  await act(async () => [...saturday.querySelectorAll("button")].find((b) => b.textContent === "Edit")!.click());
  await click("Save");
  expect(saturday.contains(notice())).toBe(true);
  expect(scrolled).toHaveBeenLastCalledWith(expect.stringContaining("1 appointment is outside"));
});

it("a later save that fails says so where it was pressed", async () => {
  save.mockResolvedValueOnce(found).mockResolvedValueOnce({ ok: false, error: "Could not save these hours." });
  await open("ana");
  await click("Edit");
  await click("Save");
  const monday = [...host.querySelectorAll("li")].find((li) => li.textContent!.startsWith("Monday"))!;
  await act(async () => [...monday.querySelectorAll("button")].find((b) => b.textContent === "Edit")!.click());
  await click("Save");
  expect(monday.textContent).toContain("Could not save these hours.");
  expect(monday.contains(notice())).toBe(false);
});
