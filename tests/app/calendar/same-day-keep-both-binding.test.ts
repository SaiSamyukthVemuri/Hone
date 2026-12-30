// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QuickBookDrawer } from "@/app/(app)/calendar/QuickBookDrawer";
import { BookAppointment } from "@/app/(app)/clients/[id]/BookAppointment";
import { DashboardRebookContext } from "@/app/(app)/calendar/dashboard-rebook-context";
import type { Service } from "@/lib/types/database";
import { SAME_DAY_ACK_FIELD } from "@/lib/booking/same-day-shared";
const calls = vi.hoisted(() => ({ book: vi.fn(), slots: vi.fn(), eligible: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }), usePathname: () => "/clients/person", useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/app/(app)/calendar/actions", () => ({
  bookAppointmentForClientAction: calls.book, createClientForCalendarBookingAction: vi.fn(), fetchLastServiceForClientAction: vi.fn(),
}));
vi.mock("@/app/(app)/clients/[id]/booking-actions", () => ({ fetchSlotsForClientBookingAction: calls.slots, fetchEligiblePractitionersAction: calls.eligible }));
const at = (h: number) => ({ start: `2040-02-05T${h + 5}:00:00Z`, end: `2040-02-05T${h + 5}:30:00Z`, startLabel: `${h}:00` });
const services = [{ id: "treatment", name: "Treatment", modality: "electrolysis", default_duration_minutes: 30, price_cents: 5000 }] as Service[];
const warning = { ok: false, sameDay: { localDate: "2040-02-05", timezone: "America/Toronto", proposed: { startsAt: at(10).start, durationMinutes: 30 }, ack: "ack-1", existing: [{ startsAt: at(13).start, durationMinutes: 30, serviceName: "Consult" }] } };
const surfaces = {
  "the calendar drawer": () => createElement(DashboardRebookContext.Provider, {
    value: { appointmentId: "a", dashboardHref: "/dashboard", clientId: "person", clientName: "Mo", serviceId: "treatment", practitionerId: "owner", durationMinutes: 30, next: null },
  }, createElement(QuickBookDrawer, {
    open: true, draft: { localDate: "2040-02-05", localTime: "10:00" }, clients: [], services, studioTimezone: "America/Toronto", timeFormat: "24h",
    practitionerCapacityEnabled: true, isOwner: true, currentPractitionerId: "owner", currentPractitionerName: "Owner", onClose: vi.fn(),
  })),
  "the client profile": () => createElement(BookAppointment, {
    clientId: "person", services, defaultDate: "2040-02-05", timezone: "America/Toronto", isOwner: true, practitionerCapacityEnabled: true,
    currentPractitionerId: "owner", currentPractitionerName: "Owner", initiallyOpen: true,
  }),
};
let root: Root;
let host: HTMLDivElement;
const press = async (...labels: string[]) => {
  const b = [...document.body.querySelectorAll("button")].find((x) => labels.includes(x.textContent ?? ""));
  expect(b, labels.join(" or ")).toBeTruthy();
  await act(async () => b!.click());
};
beforeEach(() => {
  vi.resetAllMocks();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  calls.eligible.mockResolvedValue({ ok: true, practitioners: [{ id: "owner", displayName: "Owner" }] });
  calls.slots.mockResolvedValue({ ok: true, slots: [at(10), at(11)] });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });
describe("Keep both appointments books what the warning described", () => {
  it.each(Object.entries(surfaces))("in %s, even when staff picked another time while waiting", async (_where, surface) => {
    let answer!: (v: unknown) => void;
    calls.book.mockReturnValueOnce(new Promise((r) => { answer = r; })).mockResolvedValue({ ok: true, appointmentId: "new" });
    await act(async () => root.render(surface()));
    await press("10:00");
    await press("Book appointment", "Confirm");
    await press("11:00");
    await act(async () => answer(warning));
    await press("Keep both appointments");
    expect(calls.book).toHaveBeenCalledTimes(2);
    const sent = calls.book.mock.calls[1][0] as FormData;
    expect(sent.get("starts_at")).toBe(at(10).start);
    expect(sent.get(SAME_DAY_ACK_FIELD)).toBe("ack-1");
  });
  it("keeps the client profile's panel open until a booking is answered, and closing it drops the warning", async () => {
    let answer!: (v: unknown) => void;
    calls.book.mockReturnValueOnce(new Promise((r) => { answer = r; }));
    await act(async () => root.render(surfaces["the client profile"]()));
    await press("10:00");
    await press("Confirm");
    await press("Close");
    expect(host.textContent).toContain("Booking…");
    await act(async () => answer(warning));
    expect(document.body.textContent).toContain("Keep both appointments");
    await press("Close");
    expect(host.querySelector("h3")).toBeNull();
    expect(document.body.textContent).not.toContain("Keep both appointments");
    // Open a fresh profile booking through the same ?book=1 entry used by the directory.
    await act(async () => root.render(null));
    await act(async () => root.render(surfaces["the client profile"]()));
    expect(host.querySelector("h3")?.textContent).toBe("Book appointment");
    expect(calls.book).toHaveBeenCalledOnce();
    expect(document.body.textContent).not.toContain("Keep both appointments");
  });
});
