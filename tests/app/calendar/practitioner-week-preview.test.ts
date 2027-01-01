// @vitest-environment jsdom
import { act, createElement as h, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PractitionerWeek } from "@/app/(app)/calendar/PractitionerWeek";
import type { AppointmentWithPractitionerColor } from "@/lib/booking/queries";
import { adoptStudioClock } from "@/lib/booking/studio-clock";
import type { TimeFormat } from "@/lib/booking/tz";

vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock("next/link", () => ({
  default: ({ children, href }: { children: ReactNode; href: string }) => h("a", { href }, children),
  useLinkStatus: () => ({ pending: false }),
}));
vi.mock("@/app/(app)/calendar/MoveAppointmentButton", () => ({ MoveAppointmentButton: () => null }));

const practitioners = ["Robin", "Jo", "Pat"].map(name => ({ id: name, name, swatchClass: "" }));
const visit = {
  id: "a", practitioner_id: "Jo", status: "confirmed",
  starts_at: "2026-12-14T14:00:00Z", ends_at: "2026-12-14T15:00:00Z", duration_minutes: 60,
  client: { id: "c", name: "Alex Sample" },
  service: { id: "s", name: "Electrolysis", modality: null, calendar_color: null },
} as AppointmentWithPractitionerColor;

let root: ReturnType<typeof createRoot>;
function render(appts: AppointmentWithPractitionerColor[], tz = "UTC", timeFormat: TimeFormat = "12h") {
  const day = {
    date: "2026-12-14", weekdayShort: "Mon", monthDayLabel: "Dec 14", appts, timedBlocks: [], recurringBreaks: [],
    availability: null, closedDay: false, blocked: false, blockedReason: null, isToday: true,
  };
  act(() => root.render(h(PractitionerWeek, {
    days: [day], initialDate: day.date, practitioners, hours: {}, tz, timeFormat, returnTo: "?view=week",
  })));
}
const card = () => document.querySelector<HTMLButtonElement>("[data-week-appointment]")!;
const dialog = () => document.querySelector('[role="dialog"]');

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ now: new Date("2026-12-14T14:59:59Z") });
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("updates the visit at its end time when previewing, and keeps keyboard focus on Escape", () => {
  render([visit]);
  const button = card();
  expect(button.textContent).not.toContain("Done");
  expect(button.textContent).not.toContain("Electrolysis");
  vi.setSystemTime(new Date(visit.ends_at));
  button.focus();
  act(() => button.click());
  expect(card().getAttribute("aria-label")).toBe("Jo · Alex Sample · 2:00 PM–3:00 PM · Electrolysis · Done");
  expect(card().querySelector('[data-status-mark="done"]')?.getAttribute("aria-hidden")).toBe("true");
  expect(dialog()?.textContent).toContain("Done");
  expect(dialog()?.querySelector("a")?.getAttribute("href")).toBe("/calendar/a?view=week#appointment-details");
  act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
  expect(dialog()).toBeNull();
  expect(document.activeElement).toBe(button);
  act(() => document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  expect(card().textContent).toContain("Electrolysis");
});

it("uses the current appointment in the card and the open preview after a refresh", () => {
  render([visit]);
  act(() => card().click());
  expect(dialog()?.querySelector("h2")?.textContent).toBe("Alex Sample");
  const updated = { ...visit, client: { id: "c", name: "Sam Example" } };
  render([updated]);
  expect(card().textContent).toContain("Sam Example");
  expect(card().getAttribute("aria-label")).toBe("Jo · Sam Example · 2:00 PM–3:00 PM · Electrolysis");
  expect(dialog()?.querySelector("h2")?.textContent).toBe("Sam Example");
  render([{ ...updated, status: "no_show" }]);
  expect(card().textContent).toContain("No-show · Sam Example");
  expect(card().getAttribute("aria-label")).toContain("No-show");
  expect(dialog()?.textContent).toContain("No-show");
  render([]);
  expect(dialog()).toBeNull();
  expect(card()).toBeNull();
});

it("updates the same visit and open preview when the time format or zone changes", () => {
  render([visit]);
  act(() => card().click());
  expect(dialog()?.textContent).toContain("2:00 PM–3:00 PM");
  render([visit], "UTC", "24h");
  expect(card().textContent).toContain("14:00");
  expect(card().getAttribute("aria-label")).toBe("Jo · Alex Sample · 14:00–15:00 · Electrolysis");
  expect(dialog()?.textContent).toContain("14:00–15:00");
  render([visit], "Asia/Kolkata", "24h");
  expect(card().title).toContain("19:30–20:30");
  expect(dialog()?.textContent).toContain("19:30–20:30");
  vi.setSystemTime(new Date(visit.ends_at));
  act(() => dialog()!.querySelector<HTMLButtonElement>("header button")!.click());
  expect(dialog()).toBeNull();
  expect(card().getAttribute("aria-label")).toBe("Jo · Alex Sample · 19:30–20:30 · Electrolysis · Done");
});

it("honors a new studio offset for the same visit and falls back outside the served interval", () => {
  const timeZone = "America/Toronto";
  render([visit], timeZone);
  expect(card().title).toContain("9:00 AM–10:00 AM");
  adoptStudioClock({ timeZone, offsets: [[Date.parse(visit.starts_at), -270]], until: Date.parse(visit.ends_at) });
  act(() => card().click());
  expect(card().title).toContain("9:30 AM–10:00 AM");
  expect(dialog()?.textContent).toContain("9:30 AM–10:00 AM");
  adoptStudioClock({ timeZone, offsets: [[Date.parse(visit.starts_at), -240]], until: Date.parse(visit.ends_at) + 1 });
  render([visit], timeZone);
  expect(card().title).toContain("10:00 AM–11:00 AM");
  expect(dialog()?.textContent).toContain("10:00 AM–11:00 AM");
});
