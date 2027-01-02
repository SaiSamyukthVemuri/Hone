// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SVC = "1a0c1a2e-1111-4222-8333-444455556666";
const ME = "9b0c1a2e-1111-4222-8333-444455556666";
const editAction = vi.fn(() => new Promise<never>(() => {}));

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
      timeFormat: "24h",
      today: "2098-12-31",
      isOwner: false,
      services: [{ id: SVC, name: "Electrolysis 15", defaultDurationMinutes: 15, priceCents: null, practitionerIds: null }],
      practitioners: [{ id: ME, displayName: "Practitioner Me" }],
      customPricing: null,
      shapeLockedReason: null,
    },
  }),
  loadEditSlotsAction: async () => ({ ok: true, slots: [] }),
  editAppointmentAction: () => editAction(),
}));

import EditAppointmentDialog from "@/app/(app)/calendar/EditAppointmentDialog";

let root: Root | null = null;
let host: HTMLElement | null = null;
const drawerEscape = vi.fn();
const onWindowKey = (e: KeyboardEvent) => {
  if (e.key === "Escape") drawerEscape();
};

beforeEach(() => {
  drawerEscape.mockClear();
  editAction.mockClear();
  window.addEventListener("keydown", onWindowKey);
});
afterEach(() => {
  window.removeEventListener("keydown", onWindowKey);
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

async function mount(onClose: () => void) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(createElement(EditAppointmentDialog, { open: true, appointmentId: "appt-1", onClose, onSaved: () => {} }));
  });
  return host;
}

const escape = () =>
  act(() => void document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));

describe("EditAppointmentDialog Escape, mounted over the preview drawer", () => {
  it("closes only the editor, never the preview drawer behind it", async () => {
    const onClose = vi.fn();
    await mount(onClose);
    escape();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(drawerEscape).not.toHaveBeenCalled();
  });

  it("is consumed while saving, so neither the editor nor the drawer closes", async () => {
    const onClose = vi.fn();
    const h = await mount(onClose);
    const notes = h.querySelector<HTMLTextAreaElement>('[data-testid="edit-notes"]')!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    act(() => {
      setValue.call(notes, "Studio note");
      notes.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => void h.querySelector<HTMLButtonElement>('[data-testid="edit-save"]')!.click());
    expect(editAction).toHaveBeenCalledTimes(1);
    escape();
    expect(onClose).not.toHaveBeenCalled();
    expect(drawerEscape).not.toHaveBeenCalled();
  });
});
