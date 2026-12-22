// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

const slots = vi.hoisted(() => vi.fn());
vi.mock("@/app/book/[slug]/actions", () => ({ fetchPublicSlotsAction: slots, fetchNextAvailableDateAction: vi.fn(), publicBookAppointmentAction: vi.fn() }));
vi.mock("@/app/book/[slug]/signup-actions", () => ({ requestBookingSignupAction: vi.fn() }));
vi.mock("@/app/book/[slug]/waitlist-actions", () => ({ submitNewClientBookingWaitlistAction: vi.fn() }));
vi.mock("@/app/book/[slug]/FirstVisitBooking", () => ({ FirstVisitBooking: () => null }));
vi.mock("@/app/portal/login/actions", () => ({ requestPortalMagicLinkAction: vi.fn() }));
const { PublicBookForm } = await import("@/app/book/[slug]/PublicBookForm");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("repeats the chosen day, time and price beside the button that books it, and marks the chosen time", async () => {
  slots.mockResolvedValue({ ok: true, slots: [], days: [{ date: "2027-01-18", slots: ["10:00 AM", "11:00 AM"].map((startLabel, i) => ({ start: `2027-01-18T1${i}:00:00Z`, end: `2027-01-18T1${i}:30:00Z`, startLabel })) }] });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const button = (text: string) => [...container.querySelectorAll("button")].find((b) => b.textContent?.includes(text))!;
  const choice = () => container.querySelector('[data-testid="booking-choice"]')!.textContent;
  try {
    await act(async () => root.render(createElement(PublicBookForm, {
      slug: "studio", studioName: "Example Studio", studioAddress: null, defaultDate: "2027-01-18", minDate: "2027-01-12", maxDate: "2027-04-12",
      services: [{ id: "a", name: "Free consultation", modality: "consultation", default_duration_minutes: 30, price_cents: 0, active: true, is_consultation: true }] as never,
    })));
    await act(async () => button("new client").click());
    expect(choice()).toContain("Choose a time above to continue.");
    await act(async () => button("11:00 AM").click());
    expect(button("11:00 AM").getAttribute("aria-pressed")).toBe("true");
    expect(button("10:00 AM").getAttribute("aria-pressed")).toBe("false");
    expect(choice()).toMatch(/Monday, January 18.*11:00 AM.*Free consultation · 30 min · \$0/);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
