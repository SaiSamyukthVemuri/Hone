// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({ practitioners: vi.fn(), slots: vi.fn(), book: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => "/clients/client", useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/app/(app)/clients/[id]/booking-actions", () => ({
  fetchEligiblePractitionersAction: actions.practitioners, fetchSlotsForClientBookingAction: actions.slots,
}));
vi.mock("@/app/(app)/calendar/actions", () => ({ bookAppointmentForClientAction: actions.book }));
const { BookAppointment } = await import("@/app/(app)/clients/[id]/BookAppointment");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("books on the day in the date field, also when the day changed before the practitioners were loaded", async () => {
  let practitionersArrive = (_: unknown) => {};
  actions.practitioners.mockReturnValue(new Promise((resolve) => { practitionersArrive = resolve; }));
  actions.slots.mockImplementation(async ({ date }: { date: string }) => ({
    ok: true, slots: [{ start: `${date}T10:00:00.000Z`, end: `${date}T10:30:00.000Z`, startLabel: "10:00 AM" }],
  }));
  actions.book.mockResolvedValue({ ok: true, appointmentId: "appointment" });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const click = (label: string) => act(async () => [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === label)!.click());
  try {
    await act(async () => root.render(createElement(BookAppointment, {
      clientId: "client", defaultDate: "2030-01-07", timezone: "UTC", isOwner: true, practitionerCapacityEnabled: false,
      services: [{ id: "service", name: "Consultation", modality: "consultation", default_duration_minutes: 30, price_cents: 0 }] as never,
      currentPractitionerId: "owner", currentPractitionerName: "Owner",
    })));
    await click("Book appointment");
    const day = container.querySelector<HTMLInputElement>('input[type="date"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(day, "2030-01-10");
      day.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => practitionersArrive({ ok: true, practitioners: [{ id: "owner", displayName: "Owner" }] }));

    expect(day.value).toBe("2030-01-10");
    await click("10:00 AM");
    await click("Confirm");
    expect((actions.book.mock.calls[0]?.[0] as FormData).get("starts_at")).toBe("2030-01-10T10:00:00.000Z");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});