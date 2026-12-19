// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({ reschedule: vi.fn() }));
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

it("keeps Cancel after a failed attempt", async () => {
  fake.reschedule.mockResolvedValueOnce({ ok: false, error: "That time is no longer available. Please choose another time.", code: "slot_taken" });
  await pickAndConfirm();
  expect(host.textContent).toContain("That time is no longer available");
  expect(link("Cancel")?.getAttribute("href")).toBe("/manage/tok");
});

// The page must not re-render after success: the moved original's token no longer
// qualifies, so a refresh (router.refresh, or revalidatePath inside the action)
// replaces this screen with "link can't be used". /portal is dynamic and never
// reused from the router cache (staleTimes.dynamic is 0), so it is fresh on arrival.
it("never re-renders the reschedule page from the action", () => {
  const source = readFileSync("app/reschedule/[token]/actions.ts", "utf8");
  expect(source).not.toMatch(/revalidatePath|refresh\(/);
});

it("keeps the success screen and links to the refreshed appointments", async () => {
  fake.reschedule.mockResolvedValueOnce({ ok: true, newAppointmentId: "new", manageUrl: "/manage/next", portalUrl: "/manage/next/portal?view=appointments", confirmationEmailStatus: "sent" });
  await pickAndConfirm();
  expect(host.textContent).toContain("You’re rescheduled.");
  expect(link("View my appointments")?.getAttribute("href")).toBe("/manage/next/portal?view=appointments");
});

it("offers no portal link after rescheduling when the studio's portal is off", async () => {
  fake.reschedule.mockResolvedValueOnce({ ok: true, newAppointmentId: "new", manageUrl: "/manage/next", portalUrl: null, confirmationEmailStatus: "sent" });
  await pickAndConfirm();
  expect(host.textContent).toContain("You’re rescheduled.");
  expect(link("View my appointments")).toBeFalsy();
});

it("binds the success screen's portal link to the NEW appointment's token", () => {
  const source = readFileSync("app/reschedule/[token]/actions.ts", "utf8");
  expect(source).toMatch(/portalUrl: portalLinkForAppointment\(newToken, [^)]*, "appointments"\)/);
});

it("HON-301: a same-day warning offers Keep both, which resends with the acknowledgement", async () => {
  fake.reschedule.mockResolvedValueOnce({
    ok: false,
    code: "same_day",
    error: "fallback",
    sameDay: {
      localDate: "2030-01-08",
      timezone: "America/Toronto",
      proposed: { startsAt: "2030-01-08T15:00:00.000Z", durationMinutes: 30 },
      existing: [{ startsAt: "2030-01-08T20:00:00.000Z", durationMinutes: 45 }],
      ack: "synthetic-ack",
    },
  });
  fake.reschedule.mockResolvedValueOnce({ ok: true, newAppointmentId: "new", manageUrl: "/manage/next", confirmationEmailStatus: "sent" });
  await pickAndConfirm();
  expect(host.textContent).toContain("10:00 AM · 30 min");
  expect(host.textContent).toContain("3:00 PM · 45 min");
  expect(host.textContent).not.toContain("fallback");
  const keep = [...host.querySelectorAll("button")].find((b) => b.textContent === "Keep both appointments")!;
  await act(async () => { keep.click(); });
  expect((fake.reschedule.mock.calls[1][0] as FormData).get("same_day_ack")).toBe("synthetic-ack");
  expect((fake.reschedule.mock.calls[1][0] as FormData).get("starts_at")).toBe("2030-01-08T15:00:00.000Z");
  expect(host.textContent).toContain("You’re rescheduled.");
});

it("HON-301: Choose another time closes the warning without rescheduling", async () => {
  fake.reschedule.mockResolvedValueOnce({
    ok: false,
    code: "same_day",
    error: "fallback",
    sameDay: { localDate: "2030-01-08", timezone: "America/Toronto", proposed: { startsAt: "2030-01-08T15:00:00.000Z", durationMinutes: 30 }, existing: [{ startsAt: "2030-01-08T20:00:00.000Z", durationMinutes: 45 }], ack: "a" },
  });
  await pickAndConfirm();
  const choose = [...host.querySelectorAll("button")].find((b) => b.textContent === "Choose another time")!;
  await act(async () => { choose.click(); });
  expect(host.querySelector('[data-testid="same-day-warning"]')).toBeNull();
  expect(fake.reschedule).toHaveBeenCalledTimes(1);
});
