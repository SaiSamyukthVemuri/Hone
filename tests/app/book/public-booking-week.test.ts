// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PublicBookForm } from "@/app/book/[slug]/PublicBookForm";
import type { FirstVisitSetup } from "@/lib/booking/first-visit-setup";
import { addDays } from "@/lib/booking/tz";
import type { Service } from "@/lib/types/database";

const calls = vi.hoisted(() => ({ legacy: vi.fn(), firstVisit: vi.fn(), practitioners: vi.fn() }));
vi.mock("@/app/book/[slug]/actions", () => ({
  fetchPublicSlotsAction: calls.legacy,
  fetchNextAvailableDateAction: vi.fn(),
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
