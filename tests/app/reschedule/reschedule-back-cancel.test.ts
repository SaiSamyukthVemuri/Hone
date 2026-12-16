// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({ refresh: vi.fn(), reschedule: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: fake.refresh }) }));
vi.mock("@/app/reschedule/[token]/actions", () => ({
  fetchRescheduleSlotsAction: async () => ({ ok: true, slots: [{ start: "2030-01-08T15:00:00.000Z", end: "2030-01-08T15:30:00.000Z", startLabel: "10:00 AM" }] }),
  fetchNextAvailableDateForRescheduleAction: async () => ({ ok: true, date: null }),
  rescheduleAppointmentViaTokenAction: fake.reschedule,
}));

import { RescheduleForm } from "@/app/reschedule/[token]/RescheduleForm";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement;
let root: Root;

beforeEach(async () => {
  fake.refresh.mockReset();
  fake.reschedule.mockReset();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(createElement(RescheduleForm, {
    token: "tok", durationMinutes: 30, studioTimezone: "America/Toronto",
    studioPublicBookingHorizonMonths: 3, requiresAcknowledgement: false, presentedPolicyHash: null,
  })));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const link = (name: string) => [...host.querySelectorAll("a")].find(a => a.textContent === name);
async function pickAndConfirm() {
  const slot = [...host.querySelectorAll("button")].find(b => b.textContent === "10:00 AM")!;
  await act(async () => { slot.click(); });
  const confirm = [...host.querySelectorAll("button")].find(b => b.textContent === "Confirm new time")!;
  await act(async () => { confirm.click(); });
}

it("offers Cancel back to the appointment details before anything is submitted", () => {
  expect(link("Cancel")?.getAttribute("href")).toBe("/manage/tok");
  expect(fake.reschedule).not.toHaveBeenCalled();
});

it("keeps Cancel after a failed attempt and does not refresh the portal", async () => {
  fake.reschedule.mockResolvedValueOnce({ ok: false, error: "That time is no longer available. Please choose another time.", code: "slot_taken" });
  await pickAndConfirm();
  expect(host.textContent).toContain("That time is no longer available");
  expect(link("Cancel")?.getAttribute("href")).toBe("/manage/tok");
  expect(fake.refresh).not.toHaveBeenCalled();
});

it("refreshes upcoming appointments right after a successful move", async () => {
  fake.reschedule.mockResolvedValueOnce({ ok: true, newAppointmentId: "new", manageUrl: "/manage/next", confirmationEmailStatus: "sent" });
  await pickAndConfirm();
  expect(host.textContent).toContain("You’re rescheduled.");
  expect(fake.refresh).toHaveBeenCalledTimes(1);
  expect(link("View my appointments")?.getAttribute("href")).toBe("/portal?view=appointments");
});
