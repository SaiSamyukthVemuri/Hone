// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, useContext, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";

const { check, push } = vi.hoisted(() => ({ check: vi.fn(), push: vi.fn() }));
vi.mock("@/app/(app)/calendar/check-time-actions", () => ({ checkCalendarTimeAction: check }));
vi.mock("@/app/(app)/calendar/find-time-actions", () => ({ findCalendarOpeningsAction: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace: vi.fn(), refresh: vi.fn() }), usePathname: () => "/calendar", useSearchParams: () => new URLSearchParams("people=ava"),
}));
vi.mock("@/app/(app)/calendar/QuickBookDrawer", () => ({
  QuickBookDrawer: ({ open }: { open: boolean }) => (open ? createElement("div", { "data-testid": "booking-panel" }) : null),
}));
vi.mock("@/app/(app)/calendar/AppointmentPreviewDrawer", () => ({ AppointmentPreviewDrawer: () => null }));
vi.mock("@/app/(app)/calendar/QuickBlockDrawer", () => ({ QuickBlockDrawer: () => null }));
vi.mock("@/app/(app)/calendar/TimedBlockEditDrawer", () => ({ TimedBlockEditDrawer: () => null }));
vi.mock("@/app/(app)/calendar/CalendarMiniMonth", () => ({ CalendarMiniMonth: () => null }));
import { CalendarSidebar } from "@/app/(app)/calendar/CalendarSidebar";
import { DayColumn } from "@/app/(app)/calendar/DayColumn";
import { OpeningContext } from "@/app/(app)/calendar/CalendarOpeningPreview";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const nearest = {
  date: "2030-03-01", localTime: "15:15", start: "2030-03-01T20:15:00Z", end: "2030-03-01T21:00:00Z",
  practitionerId: "maya", practitionerName: "Maya", serviceId: "long",
};
const refused = {
  ok: true, bookable: false, ownerMayOverride: false, nearest, searchedThrough: null,
  reasons: [{ title: "Another appointment is here", detail: "This time is taken from 1:00 PM to 2:00 PM." }],
};
let host: HTMLElement;
let root: ReturnType<typeof createRoot>;
let desktop = true;
const button = (label: string | RegExp) => [...host.querySelectorAll("button")].find((b) =>
  typeof label === "string" ? b.textContent === label : label.test(b.getAttribute("aria-label") ?? ""))!;
const click = (label: string) => act(async () => { button(label).click(); });
const field = (label: string) => [...host.querySelectorAll("label")].find((l) => l.textContent!.startsWith(label))!.querySelector<HTMLInputElement>("input, select")!;
const setField = (label: string, value: string) => act(async () => {
  const el = field(label);
  const proto = el.tagName === "SELECT" ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event(el.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
});
const tapGrid = () => act(async () => {
  button(/Open quick-book draft/).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
});

function FinishBooking() {
  const opening = useContext(OpeningContext);
  return createElement("button", { onClick: () => opening!.booked() }, "Finish booking");
}

async function mount({ isOwner = true, grid = true, week = false, shown = ["ava"], rebookService = "" } = {}) {
  const column = {
    date: "2030-03-01", appts: [], timedBlocks: [], recurringBreaks: [], blocked: false, tz: "America/Toronto", timeFormat: "12h", isOwner,
    practitionerCapacityEnabled: true, currentPractitionerId: "ava", currentPractitionerName: "Ava", clients: [], services: [], isToday: false,
    availability: null, closedDay: false, teamColumn: week ? undefined : { practitionerId: "maya", name: "Maya", allowCreate: true },
  } as ComponentProps<typeof DayColumn>;
  await act(async () => root.render(createElement(CalendarSidebar, {
    studioId: "home", viewerId: "ava", view: "day", anchorDate: "2030-03-01", selectedDate: "2030-03-01", today: "2030-02-01",
    practitioners: [{ id: "ava", name: "Ava", swatchClass: "", colorLabel: "" }, { id: "maya", name: "Maya", swatchClass: "", colorLabel: "" }],
    selectedIds: shown, selectionParam: shown.join(","), insights: { label: "", summary: "", minutes: 0, count: 0 } as never,
    findTime: { services: [{ id: "long", name: "Treatment", default_duration_minutes: 45 }, { id: "short", name: "Electrolysis", default_duration_minutes: 30 }], isOwner, hasDayView: true, timeFormat: "12h",
      ...(rebookService && { rebookId: "previous", rebook: { serviceId: rebookService, durationMinutes: 45, practitionerId: "maya", clientId: "client" } }) },
  } as unknown as ComponentProps<typeof CalendarSidebar>, grid ? createElement(DayColumn, column) : null, createElement(FinishBooking))));
}

beforeEach(() => {
  desktop = true;
  vi.resetAllMocks();
  vi.stubGlobal("matchMedia", (query: string) => ({
    get matches() { return query.includes("min-width") && desktop; }, addEventListener: () => {}, removeEventListener: () => {},
  }));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("Check a time on the calendar", () => {
  it("explains a time chosen on the calendar and hands the nearest one to the normal booking preview", async () => {
    check.mockResolvedValue(refused);
    await mount();
    await click("Check a time");
    await click("Choose on the calendar");
    expect(host.textContent).toContain("Choose the time you want to check on the calendar.");
    await tapGrid();
    expect(check).toHaveBeenCalledWith({ serviceId: "long", practitionerId: "maya", date: "2030-03-01", localTime: field("Time").value });
    expect(host.querySelector('[data-testid="booking-panel"]')).toBeNull();
    expect(host.textContent).toContain("Another appointment is here");
    expect(host.textContent).toContain("This time is taken from 1:00 PM to 2:00 PM.");
    expect(host.textContent).toContain("Fri, Mar 1 with Maya");
    await click("Show on calendar");
    expect(push.mock.calls[0]![0]).toContain("day=2030-03-01");
    expect(button(/^Book 3:15 PM with Maya$/)).toBeDefined();
  });

  it("goes back to booking on the calendar after one choice, or when cancelled", async () => {
    check.mockResolvedValue(refused);
    await mount();
    await click("Check a time");
    await click("Choose on the calendar");
    await tapGrid();
    await tapGrid();
    expect(check).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[data-testid="booking-panel"]')).not.toBeNull();
    await click("Choose on the calendar");
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    expect(host.textContent).not.toContain("Choose the time you want to check on the calendar.");
  });

  it("closes the phone panel to choose, then opens it again with the answer", async () => {
    desktop = false;
    check.mockResolvedValue(refused);
    await mount();
    await click("Check a time");
    expect(host.querySelector("aside")!.dataset.open).toBe("true");
    await click("Choose on the calendar");
    expect(host.querySelector("aside")!.dataset.open).toBe("false");
    await tapGrid();
    expect(host.querySelector("aside")!.dataset.open).toBe("true");
    expect(host.textContent).toContain("Another appointment is here");
  });

  it("offers typing a time when the view has no times to choose, and clears an answer that no longer matches", async () => {
    check.mockResolvedValue({ ...refused, nearest: null, searchedThrough: "2030-03-29", ownerMayOverride: true });
    await mount({ grid: false });
    await click("Check a time");
    expect(button("Choose on the calendar")).toBeUndefined();
    expect(button("Check this time").disabled).toBe(true);
    await setField("Time", "13:30");
    await setField("Practitioner", "maya");
    await click("Check this time");
    expect(check).toHaveBeenCalledWith({ serviceId: "long", practitionerId: "maya", date: "2030-03-01", localTime: "13:30" });
    expect(host.textContent).toContain("Why 1:30 PM on Fri, Mar 1 cannot be booked");
    expect(host.textContent).toContain("No time can be booked through Fri, Mar 29.");
    expect(host.textContent).toContain("As the owner you can still book this time.");
    await setField("Service", "short");
    expect(host.textContent).not.toContain("Another appointment is here");
  });

  it("ignores a late answer for an earlier question", async () => {
    let finish!: (value: unknown) => void;
    check.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    await mount({ grid: false });
    await click("Check a time");
    await setField("Time", "13:30");
    await click("Check this time");
    expect(button("Checking…").disabled).toBe(true);
    await setField("Time", "14:30");
    await act(async () => finish(refused));
    expect(host.textContent).not.toContain("Another appointment is here");
  });

  it("says when a time can be booked, and lets a failed check be tried again", async () => {
    check.mockResolvedValueOnce({ ok: false, error: "Could not check this time. Please try again." }).mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ ok: true, bookable: true, opening: nearest });
    await mount({ grid: false });
    await click("Check a time");
    await setField("Time", "15:15");
    await click("Check this time");
    expect(host.querySelector('[role="alert"]')!.textContent).toContain("Could not check this time.");
    await click("Try again");
    expect(host.querySelector('[role="alert"]')!.textContent).toContain("Could not check this time.");
    await click("Try again");
    expect(host.textContent).toContain("3:15 PM can be booked");
  });

  it("starts from the service, practitioner and date searched in Find time, and names who the answer is for", async () => {
    check.mockResolvedValue({ ok: true, bookable: true, opening: { ...nearest, serviceId: "short" } });
    await mount({ grid: false });
    await click("+ Appointment");
    await setField("Service", "short");
    await setField("Practitioner", "maya");
    await setField("From", "2030-03-05");
    await click("Why is a time missing?");
    expect([field("Service").value, field("Practitioner").value, field("Date").value]).toEqual(["short", "maya", "2030-03-05"]);
    await setField("Time", "13:30");
    await click("Check this time");
    expect(check).toHaveBeenCalledWith({ serviceId: "short", practitionerId: "maya", date: "2030-03-05", localTime: "13:30" });
    expect(host.querySelector('[role="status"]')!.textContent).toContain("Fri, Mar 1 with Maya");
  });

  it("asks for a service when the one being rebooked is no longer offered", async () => {
    await mount({ grid: false, rebookService: "retired" });
    await click("Why is a time missing?");
    await setField("Time", "13:30");
    expect([field("Service").value, field("Practitioner").value]).toEqual(["", "maya"]);
    expect(host.textContent).toContain("Choose a service to check this time.");
    expect(button("Check this time").disabled).toBe(true);
  });

  it("checks the one person whose week is shown, whoever the form had", async () => {
    check.mockResolvedValue(refused);
    await mount({ week: true, shown: ["maya"] });
    await click("Check a time");
    expect(field("Practitioner").value).toBe("maya");
    await setField("Practitioner", "ava");
    await click("Choose on the calendar");
    await tapGrid();
    expect(check).toHaveBeenCalledTimes(1);
    expect(check.mock.calls[0]![0]).toMatchObject({ practitionerId: "maya", date: "2030-03-01" });
    expect(field("Practitioner").value).toBe("maya");
  });

  it("asks who the time is for when the calendar shows several people", async () => {
    check.mockResolvedValue(refused);
    await mount({ week: true, shown: ["ava", "maya"] });
    await click("Check a time");
    expect(field("Practitioner").value).toBe("");
    await click("Choose on the calendar");
    await tapGrid();
    expect(check).not.toHaveBeenCalled();
    expect(field("Time").value).not.toBe("");
    expect(host.textContent).toContain("Choose a practitioner to check this time.");
    expect(button("Check this time").disabled).toBe(true);
    await setField("Practitioner", "maya");
    expect(host.textContent).not.toContain("Choose a practitioner to check this time.");
    await click("Check this time");
    expect(check.mock.calls[0]![0]).toMatchObject({ practitionerId: "maya" });
  });

  it("checks a chosen time once, with the service on screen, and never again on its own", async () => {
    check.mockResolvedValue(refused);
    await mount();
    await click("Check a time");
    await click("Choose on the calendar");
    await setField("Service", "short");
    await tapGrid();
    expect(check.mock.calls[0]![0]).toMatchObject({ serviceId: "short" });
    await click("Back to Find time");
    await click("Check a time");
    expect(field("Time").value).toBe("");
    await setField("Time", "10:00");
    await click("Finish booking");
    expect(field("Time").value).toBe("");
    expect(check).toHaveBeenCalledTimes(1);
  });

  it("stops choosing on the calendar when the panel is left", async () => {
    await mount();
    await click("Check a time");
    await click("Choose on the calendar");
    await click("Browse");
    expect(host.textContent).not.toContain("Choose the time you want to check on the calendar.");
    await tapGrid();
    expect(host.querySelector('[data-testid="booking-panel"]')).not.toBeNull();
    expect(check).not.toHaveBeenCalled();
  });

  it("limits a team member to their own times", async () => {
    await mount({ isOwner: false, grid: false });
    await click("Check a time");
    expect([...(field("Practitioner") as unknown as HTMLSelectElement).options].map((o) => o.textContent)).toEqual(["Ava"]);
  });
});
