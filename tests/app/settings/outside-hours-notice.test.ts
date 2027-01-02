// @vitest-environment jsdom
import { act, createElement as h, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const a = vi.hoisted(() => ({
  upsertDayDefaultAction: vi.fn(), saveWeeklyDefaultsAction: vi.fn(), upsertOverrideAction: vi.fn(), deleteOverrideAction: vi.fn(),
  createBlockoutAction: vi.fn(), deleteBlockoutAction: vi.fn(),
  upsertScopedDayDefaultAction: vi.fn(), resetPractitionerDayAction: vi.fn(), customizePractitionerWeekAction: vi.fn(),
  resetPractitionerWeekAction: vi.fn(), upsertScopedOverrideAction: vi.fn(), resetPractitionerOverrideAction: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));
vi.mock("@/app/(app)/settings/availability/actions", () => a);
import { AvailabilityClient } from "@/app/(app)/settings/availability/AvailabilityClient";
import { PractitionerWeekEditor } from "@/app/(app)/settings/availability/PractitionerWeekEditor";
import { UnsavedChangesProvider } from "@/components/settings/unsaved-changes";

const visits = [
  { id: "v1", when: "Tuesday, January 5, 4:30 PM to 5:30 PM", client: "Sky Sample", practitioner: "Mia" },
  { id: "v2", when: "Wednesday, January 6, 10:00 AM to 11:00 AM", client: "Ana Sample", practitioner: null },
];
const found = (list = visits) => ({ ok: true, outsideHours: { checked: true, visits: list } });
const unchecked = { ok: true, outsideHours: { checked: false } };
const row = { studio_id: "s", created_at: "2026-01-01", updated_at: "2026-01-01", is_open: true, open_time: "09:00:00", close_time: "17:00:00" };
const studioScreen = h(AvailabilityClient, {
  studioSlug: "example", appOrigin: "https://example.invalid", blockouts: [],
  defaults: [{ ...row, id: "mon", day_of_week: 1 }],
  overrides: [{ ...row, id: "sp", effective_date: "2027-01-06", note: null }],
});
const personScreen = h(PractitionerWeekEditor, {
  practitionerId: "me", practitionerName: "Mia", practitionerColor: "blue", timeFormat: "12h", overrides: [],
  week: [0, 1, 2, 3, 4, 5, 6].map((day_of_week) => ({ day_of_week, is_open: true, open_time: "09:00", close_time: "17:00", source: "practitioner" as const, hasCustom: true })),
});

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const f of Object.values(a)) f.mockReset();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const render = (screen: ReactElement) => act(() => root.render(h(UnsavedChangesProvider, { children: screen })));
const click = async (label: string) => {
  const button = [...host.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent) === label);
  await act(async () => button!.click());
};
const notices = () => [...host.querySelectorAll<HTMLElement>('[data-testid="outside-hours"]')];
const list = (notice: HTMLElement) => notice.querySelector("ul")!;
const saveMonday = async () => { await click("Edit Monday"); await click("Save"); };

it("lists each visit with its time, client, person and a way to open it", async () => {
  a.upsertDayDefaultAction.mockResolvedValue(found());
  render(studioScreen);
  expect(notices()).toEqual([]);
  await saveMonday();
  const [notice] = notices();
  expect(notice.querySelector('[role="alert"]')!.textContent).toBe("2 appointments are outside your new working hours.");
  expect(notice.textContent).toContain("Nothing has been moved or cancelled.");
  expect(list(notice).hidden).toBe(true);
  await click("Review appointments");
  expect(list(notice).hidden).toBe(false);
  expect([...notice.querySelectorAll("a")].map((l) => [l.getAttribute("href"), l.textContent])).toEqual([
    ["/calendar/v1", "Tuesday, January 5, 4:30 PM to 5:30 PM, Sky Sample with Mia (opens in a new tab)"],
    ["/calendar/v2", "Wednesday, January 6, 10:00 AM to 11:00 AM, Ana Sample (opens in a new tab)"],
  ]);
});

it("opens a visit in a new tab, so this list stays", async () => {
  a.upsertDayDefaultAction.mockResolvedValue(found());
  render(studioScreen);
  await saveMonday();
  expect([...notices()[0].querySelectorAll("a")].map((l) => [l.target, l.rel])).toEqual([["_blank", "noopener noreferrer"], ["_blank", "noopener noreferrer"]]);
});

it.each([["visits outside", () => found()], ["a check that could not be made", () => ({ ok: true, outsideHours: { checked: false } })]])("a second save with the same result is announced again: %s", async (_n, answer) => {
  a.upsertDayDefaultAction.mockImplementation(async () => answer());
  render(studioScreen);
  await saveMonday();
  const first = host.querySelector('[role="alert"]');
  await saveMonday();
  const second = host.querySelector('[role="alert"]');
  expect(second!.textContent).toBe(first!.textContent);
  expect(second).not.toBe(first);
});

it("the button closes the list again, and a new save starts closed", async () => {
  a.upsertDayDefaultAction.mockImplementation(async () => found());
  render(studioScreen);
  await saveMonday();
  const button = () => notices()[0].querySelector("button")!;
  expect(button().getAttribute("aria-expanded")).toBe("false");
  expect(button().getAttribute("aria-controls")).toBe(list(notices()[0]).id);
  await click("Review appointments");
  expect(button().getAttribute("aria-expanded")).toBe("true");
  await click("Review appointments");
  expect(list(notices()[0]).hidden).toBe(true);
  await click("Review appointments");
  await saveMonday();
  expect(list(notices()[0]).hidden).toBe(true);
});

it("uses the singular for one visit", async () => {
  a.upsertDayDefaultAction.mockResolvedValue(found(visits.slice(0, 1)));
  render(studioScreen);
  await saveMonday();
  expect(notices()[0].textContent).toContain("1 appointment is outside your new working hours.Nothing has been moved or cancelled.Review appointment");
  expect(notices()[0].querySelector("button")!.textContent).toBe("Review appointment");
});

it("says the save counted and the check did not, and a later clear check removes it", async () => {
  a.upsertDayDefaultAction.mockResolvedValueOnce(unchecked).mockResolvedValueOnce(found([]));
  render(studioScreen);
  await saveMonday();
  expect(notices()[0].textContent).toBe("Your hours are saved. We couldn’t check for booked appointments outside them. Please look at your calendar.");
  await saveMonday();
  expect(notices()).toEqual([]);
});

it("a later save that fails keeps the list on screen", async () => {
  a.upsertDayDefaultAction.mockResolvedValueOnce(found()).mockResolvedValueOnce({ ok: false, error: "Could not save these hours." });
  render(studioScreen);
  await saveMonday();
  await saveMonday();
  expect(host.textContent).toContain("Could not save these hours.");
  expect(notices()).toHaveLength(1);
});

it("removing special hours shows the list beside special hours, once", async () => {
  a.deleteOverrideAction.mockResolvedValue(found());
  render(studioScreen);
  await click("Remove");
  expect(Object.fromEntries(a.deleteOverrideAction.mock.calls[0][0])).toEqual({ id: "sp", effective_date: "2027-01-06" });
  expect(notices()).toHaveLength(1);
  expect(host.querySelector("#special-hours")!.closest("section")!.contains(notices()[0])).toBe(true);
});

it("a person's own hours show the same notice under the saved message", async () => {
  a.upsertScopedDayDefaultAction.mockResolvedValue(found());
  render(personScreen);
  await click("Edit");
  await click("Save");
  expect(host.querySelector('[role="status"]')!.textContent).toBe("Saved Sunday hours for Mia.");
  expect(notices()).toHaveLength(1);
});
