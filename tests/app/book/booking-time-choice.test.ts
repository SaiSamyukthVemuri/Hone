// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Service } from "@/lib/types/database";

const slots = vi.hoisted(() => vi.fn());
vi.mock("@/app/book/[slug]/actions", () => ({ fetchPublicSlotsAction: slots, fetchNextAvailableDateAction: vi.fn(), publicBookAppointmentAction: vi.fn() }));
vi.mock("@/app/book/[slug]/signup-actions", () => ({ requestBookingSignupAction: vi.fn() }));
vi.mock("@/app/book/[slug]/waitlist-actions", () => ({ submitNewClientBookingWaitlistAction: vi.fn() }));
vi.mock("@/app/book/[slug]/FirstVisitBooking", () => ({ FirstVisitBooking: () => null }));
vi.mock("@/app/portal/login/actions", () => ({ requestPortalMagicLinkAction: vi.fn() }));
const { PublicBookForm } = await import("@/app/book/[slug]/PublicBookForm");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const consultation: Service = {
  id: "a", studio_id: "studio", name: "Free consultation", modality: "consultation", description: null,
  default_duration_minutes: 30, price_cents: 0, active: true, sort_order: 0, pre_care_instructions: null,
  created_at: "2026-12-01T10:00:00Z", updated_at: "2026-12-01T10:00:00Z",
};
let container: HTMLDivElement;
let root: Root;
const button = (text: string) => [...container.querySelectorAll("button")].find((b) => b.textContent?.includes(text))!;
const days = () => [...container.querySelectorAll('[aria-label="Week availability"] button[aria-pressed]')];

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 31, 23, 59));
  slots.mockReset().mockResolvedValue({
    ok: true,
    slots: [],
    days: [
      { date: "2027-01-18", slots: ["10:00 AM", "11:00 AM"].map((startLabel, i) => ({
        start: `2027-01-18T1${i}:00:00Z`, end: `2027-01-18T1${i}:30:00Z`, startLabel,
      })) },
      { date: "2027-01-19", slots: [] },
    ],
  });
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  await act(async () => root.render(createElement(PublicBookForm, {
    slug: "studio", studioName: "Example Studio", studioAddress: null, services: [consultation],
    defaultDate: "2027-01-18", minDate: "2027-01-12", maxDate: "2027-04-12",
  })));
  await act(async () => button("new client").click());
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("says which time is chosen, not only by colour", async () => {
  await act(async () => button("11:00 AM").click());
  expect(button("11:00 AM").getAttribute("aria-pressed")).toBe("true");
  expect(button("10:00 AM").getAttribute("aria-pressed")).toBe("false");
});

it("reuses the week labels while typing and updates them when the local year changes", async () => {
  const name = container.querySelector<HTMLInputElement>("input[required]:not([type])")!;
  const typeName = (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(name, value);
    name.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const date = new Date(2027, 0, 18);
  const format = { weekday: "long", month: "long", day: "numeric" } as const;
  const nextYear = date.toLocaleDateString(undefined, { ...format, year: "numeric" });
  const thisYear = date.toLocaleDateString(undefined, format);
  expect(days()[0].getAttribute("aria-label")).toBe(`${nextYear}, 2 times`);
  expect(container.textContent).toContain(`Available times for ${nextYear}`);

  const formatDate = vi.spyOn(Date.prototype, "toLocaleDateString");
  await typeName("A");
  expect(name.getAttribute("value")).toBe("A");
  expect(formatDate).not.toHaveBeenCalled();

  vi.setSystemTime(new Date(2027, 0, 1));
  await typeName("Ab");
  expect(days()[0].getAttribute("aria-label")).toBe(`${thisYear}, 2 times`);
  expect(container.textContent).toContain(`Available times for ${thisYear}`);
  expect(container.textContent).not.toContain(nextYear);
  expect(slots).toHaveBeenCalledOnce();
});

it("tracks the selected day and replaces the week after a failed lookup and retry", async () => {
  const format = new Intl.DateTimeFormat(undefined, { weekday: "long", month: "long", day: "numeric", year: "numeric" });
  const tuesday = format.format(new Date(2027, 0, 19));
  const monday = format.format(new Date(2027, 0, 25));
  await act(async () => button("11:00 AM").click());
  await act(async () => button("Tue").click());
  expect(days()[1].getAttribute("aria-pressed")).toBe("true");
  expect(container.textContent).toContain(`Available times for ${tuesday}`);
  expect(container.textContent).toContain(`No availability on ${tuesday}.`);
  await act(async () => button("Mon").click());
  expect(button("11:00 AM").getAttribute("aria-pressed")).toBe("false");
  expect(slots).toHaveBeenCalledOnce();

  slots.mockResolvedValueOnce({ ok: false, error: "Try later" });
  await act(async () => button("Next week").click());
  expect(days()).toHaveLength(0);
  expect(container.textContent).toContain(`Times for ${monday} could not be loaded.`);
  expect(container.textContent).not.toContain("No availability on");

  slots.mockResolvedValueOnce({ ok: true, days: [{ date: "2027-01-25", slots: [] }] });
  await act(async () => button("Try again").click());
  expect(slots).toHaveBeenCalledTimes(3);
  expect(days()[0].getAttribute("aria-label")).toBe(`${monday}, 0 times`);
  expect(container.textContent).toContain(`No availability on ${monday}.`);
});
