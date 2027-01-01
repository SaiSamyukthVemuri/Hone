// @vitest-environment jsdom
import { act, Component, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PublicBookForm } from "@/app/book/[slug]/PublicBookForm";
import type { FirstVisitSetup } from "@/lib/booking/first-visit-setup";
import { addDays } from "@/lib/booking/tz";
import type { Service } from "@/lib/types/database";

const calls = vi.hoisted(() => ({ legacy: vi.fn(), next: vi.fn(), firstVisit: vi.fn(), practitioners: vi.fn() }));
vi.mock("@/app/book/[slug]/actions", () => ({
  fetchPublicSlotsAction: calls.legacy,
  fetchNextAvailableDateAction: calls.next,
  publicBookAppointmentAction: vi.fn(),
}));
vi.mock("@/app/book/[slug]/first-visit-actions", () => ({
  firstVisitPractitionersAction: calls.practitioners,
  firstVisitSlotsAction: calls.firstVisit,
  startFirstVisitBookingAction: vi.fn(),
}));
vi.mock("@/app/book/[slug]/visit/finish/actions", () => ({ finishBookingAction: vi.fn() }));
vi.mock("@/app/book/[slug]/signup-actions", () => ({ requestBookingSignupAction: vi.fn() }));
vi.mock("@/app/book/[slug]/waitlist-actions", () => ({ submitNewClientBookingWaitlistAction: vi.fn() }));
vi.mock("@/app/portal/login/actions", () => ({ requestPortalMagicLinkAction: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const services: Service[] = [{
  id: "consult", studio_id: "studio", name: "Consultation", modality: "consultation", description: null,
  default_duration_minutes: 30, price_cents: 0, active: true, sort_order: 0, pre_care_instructions: null,
  created_at: "2026-12-12T10:00:00Z", updated_at: "2026-12-12T10:00:00Z",
}];
const setup: FirstVisitSetup = {
  consents: [], cardAuthorization: null, cardPolicy: "disabled", intakePolicy: "after_booking", policyText: null,
};
const from = "2027-01-12";
const days = Array.from({ length: 7 }, (_, i) => {
  const date = addDays(from, i);
  return { date, slots: [{ start: `${date}T10:00:00Z`, end: `${date}T10:30:00Z`, startLabel: "10:00 AM" }] };
});

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.clearAllMocks();
  calls.next.mockReset();
  calls.practitioners.mockResolvedValue({ ok: true, practitioners: [{ id: "p1", name: "Practitioner" }] });
  calls.firstVisit.mockResolvedValue({ ok: true, days });
  calls.legacy.mockResolvedValue({ ok: true, days, slots: days[0].slots });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

function button(label: string) {
  const match = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
  if (!match) throw new Error(`Missing button: ${label}`);
  return match;
}

const click = (label: string) => act(async () => button(label).click());
const choose = "New clients · Book a consultation";

async function renderBooking(stepsFirst: boolean, firstVisitSetup: FirstVisitSetup | null) {
  await act(async () => root.render(createElement(PublicBookForm, {
    slug: "studio", studioName: "Studio", studioAddress: null, services, stepsFirst, firstVisitSetup,
    defaultDate: from, minDate: from, maxDate: "2027-04-12", returningLogin: "Sign in",
  })));
}

it("loads only the first-visit week when choosing a consultation and after Change", async () => {
  await renderBooking(true, setup);
  await click(choose);
  expect(calls.firstVisit).toHaveBeenCalledOnce();
  expect(calls.firstVisit).toHaveBeenCalledWith({ slug: "studio", serviceId: "consult", practitionerId: "p1", from, days: 7 });
  await click("10:00 AM");
  expect(button("10:00 AM").getAttribute("aria-pressed")).toBe("true");
  expect(calls.legacy).not.toHaveBeenCalled();

  await click("Change");
  await click(choose);
  expect(calls.firstVisit).toHaveBeenCalledTimes(2);
  expect(button("10:00 AM").getAttribute("aria-pressed")).toBe("false");
  expect(calls.legacy).not.toHaveBeenCalled();
});

it("loads the legacy week if the first-visit setup disappears while choosing a time", async () => {
  await renderBooking(true, setup);
  await click(choose);
  expect(calls.legacy).not.toHaveBeenCalled();
  await renderBooking(true, null);
  expect(calls.legacy).toHaveBeenCalledOnce();
  await click("10:00 AM");
  expect(button("10:00 AM").getAttribute("aria-pressed")).toBe("true");
});

it.each([true, false])("keeps week loading and retry without first-visit setup (stepsFirst: %s)", async (stepsFirst) => {
  calls.legacy.mockResolvedValueOnce({ ok: false, error: "Could not load slots" });
  await renderBooking(stepsFirst, null);
  await click(choose);
  expect(calls.legacy).toHaveBeenCalledOnce();
  expect(calls.legacy).toHaveBeenCalledWith({ slug: "studio", serviceId: "consult", date: from, week: true });
  await click("Try again");
  expect(calls.legacy).toHaveBeenCalledTimes(2);
  await click("10:00 AM");
  expect(button("10:00 AM").getAttribute("aria-pressed")).toBe("true");
  expect(calls.firstVisit).not.toHaveBeenCalled();
});

it.each([
  { issue: "lost initial connection", failure: new TypeError("Failed to fetch") },
  { issue: "stale deployment", failure: Object.assign(new Error("Stale action"), { name: "UnrecognizedActionError" }) },
])("sends a $issue to the booking boundary exactly once before any input", async ({ failure }) => {
  const reported = vi.fn();
  class Boundary extends Component<{ children?: ReactNode }, { failed: boolean }> {
    state = { failed: false };
    static getDerivedStateFromError() { return { failed: true }; }
    componentDidCatch(error: Error) { reported(error); }
    render() { return this.state.failed ? "Booking boundary" : this.props.children; }
  }
  calls.legacy.mockRejectedValueOnce(failure);
  await act(async () => root.render(createElement(Boundary, null, createElement(PublicBookForm, {
    slug: "studio", studioName: "Studio", studioAddress: null, services,
    defaultDate: from, minDate: from, maxDate: "2027-04-12", returningLogin: "Sign in",
  }))));
  await click(choose);
  expect(calls.legacy).toHaveBeenCalledOnce();
  expect(reported).toHaveBeenCalledOnce();
  expect(reported).toHaveBeenCalledWith(failure);
  expect(host.textContent).toBe("Booking boundary");
});

it("retains input entered before the first week finishes loading and retries in place", async () => {
  const request = Promise.withResolvers<never>();
  calls.legacy.mockReturnValueOnce(request.promise);
  await renderBooking(false, null);
  await click(choose);
  const input = host.querySelector<HTMLInputElement>("input[type=email]")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "visitor@example.test");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => request.reject(new TypeError("Failed to fetch")));
  expect(host.textContent).toContain("could not be loaded");
  expect(host.textContent).not.toContain("No availability");
  await click("Try again");
  expect(calls.legacy).toHaveBeenCalledTimes(2);
  expect(host.querySelector<HTMLInputElement>("input[type=email]")!.value).toBe("visitor@example.test");
  expect(button("10:00 AM").getAttribute("aria-pressed")).toBe("false");
});

it("retries the selected week after losing the connection during navigation", async () => {
  await renderBooking(false, null);
  await click(choose);
  await click("10:00 AM");
  calls.legacy.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await click("Next week");
  expect(host.textContent).toContain("could not be loaded");
  expect(host.textContent).not.toContain("No availability");
  expect(host.textContent).not.toContain("10:00 AM");
  const date = addDays(from, 7);
  calls.legacy.mockResolvedValueOnce({ ok: true, slots: [{ start: date + "T11:00:00Z", end: date + "T11:30:00Z", startLabel: "11:00 AM" }] });
  await click("Try again");
  expect(calls.legacy).toHaveBeenLastCalledWith(expect.objectContaining({ date }));
  expect(button("11:00 AM").getAttribute("aria-pressed")).toBe("false");
});

it.each(["offline", "refused"])("keeps the original date and permits another search when next available fails (%s)", async (failure) => {
  calls.legacy.mockResolvedValueOnce({ ok: true, slots: [] });
  if (failure === "offline") calls.next.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  else calls.next.mockResolvedValueOnce({ ok: false, error: "Try again later" });
  calls.next.mockResolvedValueOnce({ ok: true, date: days[1].date });
  await renderBooking(false, null);
  await click(choose);
  await click("Next available");
  expect(host.querySelector<HTMLInputElement>('input[type="date"]')?.value).toBe(from);
  expect(host.textContent).not.toContain("Tap a time to confirm");
  expect(host.textContent).toMatch(/try again/i);
  await click("Next available");
  expect(host.querySelector<HTMLInputElement>('input[type="date"]')?.value).toBe(days[1].date);
  await click("Back to previous result");
  expect(host.querySelector<HTMLInputElement>('input[type="date"]')?.value).toBe(from);
});

it.each([
  ["practitioners", "offline", new TypeError("Failed to fetch")],
  ["firstVisit", "offline", new TypeError("Failed to fetch")],
  ["practitioners", "interrupted body", new TypeError("network error")],
  ["firstVisit", "interrupted body", new TypeError("network error")],
  ["practitioners", "unexpected response", new Error("An unexpected response was received from the server.")],
  ["firstVisit", "unexpected response", new Error("An unexpected response was received from the server.")],
] as const)("recovers a first visit after a dropped %s request (%s)", async (step, _label, failure) => {
  calls[step].mockRejectedValueOnce(failure);
  await renderBooking(true, setup);
  await click(choose);
  expect(host.textContent).not.toContain("Loading times");
  expect(host.textContent).not.toContain("No times");
  if (step === "practitioners") expect(calls.firstVisit).not.toHaveBeenCalled();
  await click("Try again");
  expect(calls.firstVisit).toHaveBeenLastCalledWith(expect.objectContaining({ practitionerId: "p1", from }));
  await click("10:00 AM");
  expect(button("10:00 AM").getAttribute("aria-pressed")).toBe("true");
});

it("ignores an old search after leaving and reopening the booking form", async () => {
  const { promise, resolve } = Promise.withResolvers<{ ok: true; date: string }>();
  calls.next.mockReturnValueOnce(promise);
  await renderBooking(false, null);
  await click(choose);
  await click("Next available day");
  await click("Change");
  await click(choose);
  await act(async () => resolve({ ok: true, date: days[1].date }));
  expect(host.querySelector<HTMLInputElement>('input[type="date"]')?.value).toBe(from);
  expect(host.textContent).not.toContain("Back to previous result");
});
