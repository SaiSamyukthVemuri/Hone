// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Service } from "@/lib/types/database";
import { addDays } from "@/lib/booking/tz";

const actions = vi.hoisted(() => ({ practitioners: vi.fn(), slots: vi.fn(), start: vi.fn(), finish: vi.fn(), push: vi.fn() }));
vi.mock("@/app/book/[slug]/first-visit-actions", () => ({
  firstVisitPractitionersAction: actions.practitioners,
  firstVisitSlotsAction: actions.slots,
  startFirstVisitBookingAction: actions.start,
}));
vi.mock("@/app/book/[slug]/visit/finish/actions", () => ({ finishBookingAction: actions.finish }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: actions.push, refresh: vi.fn() }) }));

import { FirstVisitBooking } from "@/app/book/[slug]/FirstVisitBooking";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TODAY = "2027-01-12";
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

const buttons = () => [...container.querySelectorAll("button")];
const slotButton = () => buttons().find((b) => b.textContent?.trim() === "10:00 AM");
const dayButtons = () => buttons().filter((b) => /^[A-Za-z]{3}\d{1,2}$/.test(b.textContent?.trim() ?? ""));
const details = () => container.querySelector("#first-visit-details-heading");
const click = async (b: HTMLElement | undefined) => {
  expect(b).toBeDefined();
  await act(async () => b!.click());
};
const byLabel = (label: string) => buttons().find((b) => b.getAttribute("aria-label") === label || b.textContent?.trim() === label);

async function type(label: string, value: string) {
  const input = [...container.querySelectorAll("label")].find((l) => l.textContent?.startsWith(label))?.querySelector("input");
  expect(input).toBeDefined();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input!.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(async () => {
  vi.resetAllMocks();
  actions.practitioners.mockResolvedValue({ ok: true, practitioners: [{ id: "p1", name: "Synthetic Practitioner" }] });
  actions.slots.mockImplementation(async ({ from, days }: { from: string; days: number }) => ({
    ok: true,
    days: Array.from({ length: days }, (_, i) => {
      const date = addDays(from, i);
      return { date, slots: [{ start: `${date}T15:00:00Z`, end: `${date}T15:30:00Z`, startLabel: "10:00 AM" }] };
    }),
  }));
  actions.start.mockResolvedValue({ ok: false, code: "other", error: "stop here" });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(createElement(FirstVisitBooking, {
    slug: "studio",
    studioName: "Synthetic Studio",
    services: [
      { id: "service", name: "Synthetic Consult", default_duration_minutes: 30, price_cents: 0 },
      { id: "other", name: "Second Consult", default_duration_minutes: 45, price_cents: 0 },
    ] as Service[],
    setup: { consents: [], cardAuthorization: null, cardPolicy: "disabled", intakePolicy: "after_booking", policyText: null },
    defaultDate: TODAY,
    minDate: TODAY,
    maxDate: "2027-04-30",
    onChangeClientType: () => {},
    portalEnabled: true,
  })));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await act(async () => root.unmount());
  container.remove();
});

const services = () => container.querySelectorAll<HTMLInputElement>('input[name="service"]');

async function switchService() {
  const { promise, resolve } = Promise.withResolvers<string>();
  actions.practitioners.mockImplementationOnce(async () => ({
    ok: true, practitioners: [{ id: await promise, name: "Synthetic Practitioner" }],
  }));
  await click(services()[1]);
  expect(actions.practitioners).toHaveBeenLastCalledWith({ slug: "studio", serviceId: "other" });
  return (id: string) => act(async () => resolve(id));
}

it.each(["p2", "p1"])("waits for the new service's practitioner (%s) before requesting times", async (practitionerId) => {
  await click(slotButton());
  expect(details()).not.toBeNull();
  expect(actions.slots).toHaveBeenCalledOnce();
  const reply = await switchService();
  expect(details()).toBeNull();
  expect(slotButton()).toBeUndefined();
  expect(container.textContent).toContain("Loading times");
  expect(actions.slots).toHaveBeenCalledOnce();

  await reply(practitionerId);
  expect(actions.slots).toHaveBeenCalledTimes(2);
  expect(actions.slots).toHaveBeenLastCalledWith(expect.objectContaining({ serviceId: "other", practitionerId }));
  expect(slotButton()?.getAttribute("aria-pressed")).toBe("false");
});

it("ignores a late practitioner reply after switching back to the original service", async () => {
  const reply = await switchService();
  await click(services()[0]);
  await reply("p2");
  expect(actions.slots).toHaveBeenCalledTimes(2);
  expect(actions.slots).toHaveBeenLastCalledWith(expect.objectContaining({ serviceId: "service", practitionerId: "p1" }));
  expect(slotButton()).toBeDefined();
});

it("clears the picked time when another day is shown, and books the time picked on that day", async () => {
  await click(slotButton());
  expect(details()).not.toBeNull();

  const other = dayButtons().find((b) => b.getAttribute("aria-pressed") === "false");
  await click(other);
  expect(details()).toBeNull();
  expect(slotButton()?.getAttribute("aria-pressed")).toBe("false");

  await click(slotButton());
  await type("Full name", "Synthetic Client");
  await type("Email", "client@example.test");
  await type("Phone", "+15555550100");
  await act(async () => container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  expect(actions.start).toHaveBeenCalledTimes(1);
  const sent = (actions.start.mock.calls[0]![0] as FormData).get("starts_at");
  expect(sent).not.toBe(`${TODAY}T15:00:00Z`);
  expect(sent).toMatch(/^2027-01-\d{2}T15:00:00Z$/);
});

it.each([["Next week"], ["Month"]])("clears the picked time after %s", async (control) => {
  await click(slotButton());
  expect(details()).not.toBeNull();
  await click(byLabel(control));
  expect(details()).toBeNull();
});

it("clears the picked time when the month changes", async () => {
  await click(byLabel("Month"));
  await click(slotButton());
  expect(details()).not.toBeNull();
  await click(byLabel("Next month"));
  expect(details()).toBeNull();
});

it("labels the Month grid's columns with the weekday of the cells under them", async () => {
  await click(byLabel("Month"));
  const header = [...container.querySelectorAll('[data-testid="month-weekdays"] span')].map((s) => s.textContent);
  const cells = [...container.querySelectorAll('[role="gridcell"]')].slice(0, 7);
  expect(header).toHaveLength(7);
  expect(cells.map((c) => c.getAttribute("aria-label")?.split(",")[0]?.slice(0, 3))).toEqual(header);
});

it.each(["Week", "Month"])("keeps the %s labels and selected time while typing without formatting dates again", async (view) => {
  const format = vi.spyOn(Date.prototype, "toLocaleDateString");
  if (view === "Month") await click(byLabel("Month"));
  else await click(byLabel("Next week"));
  expect(format).toHaveBeenCalled();

  await click(slotButton());
  const calendar = () => container.querySelector('[aria-labelledby="first-visit-date-heading"]')!.innerHTML;
  const before = calendar();
  format.mockClear();
  await type("Full name", "A");
  await type("Full name", "Al");
  expect(container.querySelector("#first-visit-name")?.getAttribute("value")).toBe("Al");
  expect(format).not.toHaveBeenCalled();
  expect(calendar()).toBe(before);
  expect(slotButton()?.getAttribute("aria-pressed")).toBe("true");
  expect(actions.slots).toHaveBeenCalledTimes(2);
});

it("updates the heading, grid and available dates across week and month changes", async () => {
  const heading = () => container.querySelector("#first-visit-date-heading")?.textContent;
  const day = new Intl.DateTimeFormat(undefined, { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });
  const month = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric", timeZone: "UTC" });
  await click(dayButtons()[1]);
  expect(heading()).toBe(day.format(new Date("2027-01-13")));
  await click(byLabel("Next week"));
  expect(heading()).toBe(day.format(new Date("2027-01-19")));
  expect(dayButtons()[0]?.getAttribute("aria-pressed")).toBe("true");

  await click(byLabel("Month"));
  const january = day.format(new Date("2027-01-19"));
  expect(byLabel(january)?.getAttribute("aria-selected")).toBe("true");
  actions.slots.mockResolvedValueOnce({ ok: false, error: "Try later" });
  await click(byLabel("Next month"));
  const february = month.format(new Date("2027-02-01"));
  expect(heading()).toBe(february);
  expect(container.querySelector('[role="grid"]')?.getAttribute("aria-label")).toBe(february);
  expect(container.textContent).toContain("couldn't load times");
  expect(byLabel(day.format(new Date("2027-02-19")))?.disabled).toBe(true);
  expect(container.querySelector('[role="gridcell"][aria-label*="no times"]')).toBeNull();
  await click(byLabel("Previous month"));
  expect(byLabel(january)?.disabled).toBe(false);
  expect(byLabel(january)?.getAttribute("aria-selected")).toBe("true");
});
