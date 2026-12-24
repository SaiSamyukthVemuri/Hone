// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SVC = "1a0c1a2e-1111-4222-8333-444455556666";
const ME = "9b0c1a2e-1111-4222-8333-444455556666";
const sameDay = {
  localDate: "2099-01-02",
  timezone: "America/Toronto",
  proposed: { startsAt: "2099-01-02T18:00:00.000Z", durationMinutes: 15 },
  existing: [{ startsAt: "2099-01-02T15:00:00.000Z", durationMinutes: 45, serviceName: "Laser" }],
  ack: "ack-1",
};
const saved = { ok: true, changed: ["time"], startsAt: "", endsAt: "", notificationStatus: "sent", message: "" };
const { editAction } = vi.hoisted(() => ({ editAction: vi.fn() }));

vi.mock("@/app/(app)/calendar/edit-appointment-actions", () => ({
  loadEditAppointmentAction: async () => ({
    ok: true,
    context: {
      appointment: {
        id: "appt-1",
        startsAt: "2099-01-01T18:00:00.000Z",
        endsAt: "2099-01-01T18:15:00.000Z",
        durationMinutes: 15,
        serviceId: SVC,
        practitionerId: ME,
        notes: null,
        notesFingerprint: "d41d8cd98f00b204e9800998ecf8427e",
        clientName: "Synthetic Client",
      },
      timezone: "America/Toronto",
      timeFormat: "12h",
      today: "2098-12-31",
      isOwner: true,
      practitionerRequired: false,
      services: [{ id: SVC, name: "Electrolysis 15", defaultDurationMinutes: 15, priceCents: null, practitionerIds: null }],
      practitioners: [{ id: ME, displayName: "Practitioner Me" }],
      customPricing: null,
      shapeLockedReason: null,
    },
  }),
  loadEditSlotsAction: async () => ({ ok: true, slots: [] }),
  editAppointmentAction: editAction,
}));

import EditAppointmentDialog from "@/app/(app)/calendar/EditAppointmentDialog";

let root: Root | null = null;
let host: HTMLElement;
const onClose = vi.fn();
const onSaved = vi.fn();
const behind = vi.fn();
const onWindowKey = (e: KeyboardEvent) => {
  if (e.key === "Escape") behind();
};
const warning = () => host.querySelector('[role="alertdialog"]');
const press = (testId: string) => act(async () => host.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)!.click());

beforeEach(async () => {
  onClose.mockClear();
  onSaved.mockClear();
  behind.mockClear();
  editAction.mockReset().mockResolvedValueOnce({ ok: false, code: "same_day", error: "x", sameDay }).mockResolvedValue(saved);
  window.addEventListener("keydown", onWindowKey);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(createElement(EditAppointmentDialog, { open: true, appointmentId: "appt-1", onClose, onSaved }));
  });
  const date = host.querySelector<HTMLInputElement>('[data-testid="edit-date"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(date, "2099-01-02");
    date.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await press("edit-save");
});
afterEach(() => {
  window.removeEventListener("keydown", onWindowKey);
  act(() => root?.unmount());
  host.remove();
  root = null;
});

describe("EditAppointmentDialog on a day the client is already booked", () => {
  it("shows the same warning Move uses, not an error line, and saves nothing yet", () => {
    expect(warning()?.textContent).toContain("This client already has an appointment on Friday, January 2");
    expect(warning()?.textContent).toContain("10:00 AM · 45 minLaser");
    expect(host.querySelector('[data-testid="edit-error"]')).toBeNull();
    expect(editAction).toHaveBeenCalledTimes(1);
    expect(onSaved).not.toHaveBeenCalled();
  });
  it("Keep both sends the same change again with the acknowledgement", async () => {
    await press("confirm-dialog-confirm");
    const [first, second] = editAction.mock.calls.map((c) => c[0]);
    expect(first).toMatchObject({ localDate: "2099-01-02", sameDayAck: null });
    expect(second).toEqual({ ...first, sameDayAck: "ack-1" });
    expect(onSaved).toHaveBeenCalledTimes(1);
  });
  it("Choose another time returns to the form with the edit kept", async () => {
    await press("confirm-dialog-cancel");
    expect(warning()).toBeNull();
    expect(host.querySelector<HTMLInputElement>('[data-testid="edit-date"]')!.value).toBe("2099-01-02");
    expect(editAction).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });
  it("Escape closes only the warning, not the form or the drawer behind it", () => {
    act(() => void warning()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    expect(warning()).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(behind).not.toHaveBeenCalled();
  });
});
