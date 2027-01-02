// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SVC = "1a0c1a2e-1111-4222-8333-444455556666";
const ME = "9b0c1a2e-1111-4222-8333-444455556666";
const editCalls: unknown[] = [];
const slotCalls: unknown[] = [];
const state: {
  isOwner: boolean;
  practitionerId: string | null;
  practitionerRequired: boolean;
  refusal: { ok: false; code: string; error: string; sameDay?: unknown };
} = {
  isOwner: true,
  practitionerId: ME,
  practitionerRequired: false,
  refusal: { ok: false, code: "outside_availability", error: "This change runs outside the practitioner's working hours." },
};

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
        practitionerId: state.practitionerId,
        notes: null,
        notesFingerprint: "d41d8cd98f00b204e9800998ecf8427e",
        clientName: "Synthetic Client",
      },
      timezone: "America/Toronto",
      timeFormat: "24h",
      today: "2098-12-31",
      isOwner: state.isOwner,
      practitionerRequired: state.practitionerRequired,
      services: [{ id: SVC, name: "Electrolysis 15", defaultDurationMinutes: 15, priceCents: null, practitionerIds: null }],
      practitioners: [{ id: ME, displayName: "Practitioner Me" }],
      customPricing: null,
      shapeLockedReason: null,
    },
  }),
  loadEditSlotsAction: async (input: unknown) => {
    slotCalls.push(input);
    return { ok: true, slots: [{ start: "2027-11-07T06:00:00.000Z", label: "1:00 AM" }] };
  },
  editAppointmentAction: async (input: unknown) => {
    editCalls.push(input);
    return state.refusal;
  },
}));

import EditAppointmentDialog from "@/app/(app)/calendar/EditAppointmentDialog";

let root: Root | null = null;
let host: HTMLElement | null = null;

beforeEach(() => {
  state.isOwner = true;
  state.practitionerId = ME;
  state.practitionerRequired = false;
  editCalls.length = 0;
  slotCalls.length = 0;
});
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

async function saveAndRefuse(code: string, error: string, sameDay?: unknown): Promise<HTMLElement> {
  state.refusal = { ok: false, code, error, sameDay };
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(createElement(EditAppointmentDialog, { open: true, appointmentId: "appt-1", onClose: () => {}, onSaved: () => {} }));
  });
  const notes = host.querySelector<HTMLTextAreaElement>('[data-testid="edit-notes"]')!;
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  act(() => {
    setValue.call(notes, "Studio note");
    notes.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    host!.querySelector<HTMLButtonElement>('[data-testid="edit-save"]')!.click();
  });
  return host;
}

const overrideLabel = (h: HTMLElement) => h.querySelector('[data-testid="edit-override"]')?.closest("label")?.textContent?.trim() ?? null;

describe("EditAppointmentDialog owner override label", () => {
  it("names the missing gap for a buffer refusal", async () => {
    const h = await saveAndRefuse("buffer_gap", "This change leaves less than the studio's usual gap before or after another appointment.");
    expect(overrideLabel(h)).toBe("Book without the required gap anyway");
  });
  it("names working hours for an outside-availability refusal", async () => {
    const h = await saveAndRefuse("outside_availability", "This change runs outside the practitioner's working hours.");
    expect(overrideLabel(h)).toBe("Book outside working hours anyway");
  });
  it("shows a practitioner no override for either refusal", async () => {
    state.isOwner = false;
    const a = await saveAndRefuse("buffer_gap", "This change leaves less than the studio's usual gap before or after another appointment.");
    expect(a.querySelector('[data-testid="edit-error"]')).not.toBeNull();
    expect(a.querySelector('[data-testid="edit-override"]')).toBeNull();
    act(() => root?.unmount());
    host?.remove();
    const b = await saveAndRefuse("outside_availability", "This change runs outside the practitioner's working hours.");
    expect(b.querySelector('[data-testid="edit-override"]')).toBeNull();
  });
  it("offers the owner a time that is not an open one, and lists the open times", async () => {
    const h = await saveAndRefuse("not_offered", "That start time isn't one of the open times for this length. Choose an open time.");
    expect(overrideLabel(h)).toBe("Use this time anyway");
    expect(h.querySelector('[data-testid="edit-alternatives"]')?.textContent).toContain("1:00 AM");
  });
  it("lists open times for an unassigned visit when assignment is not required", async () => {
    state.practitionerId = null;
    await saveAndRefuse("not_offered", "x");
    expect(slotCalls).toEqual([expect.objectContaining({ practitionerId: null })]);
  });
  it("never offers an override for an overlap", async () => {
    const h = await saveAndRefuse("conflict", "This change overlaps another appointment or blocked time. Choose another start time or a shorter length.");
    expect(h.querySelector('[data-testid="edit-override"]')).toBeNull();
  });
});

describe("EditAppointmentDialog unassigned appointment", () => {
  it("saves a notes edit that keeps the appointment unassigned when assignment is not required", async () => {
    state.practitionerId = null;
    await saveAndRefuse("conflict", "x");
    expect(editCalls).toHaveLength(1);
    expect(editCalls[0]).toMatchObject({ practitionerId: null, notesChanged: true });
  });
  it("asks for a practitioner before saving in capacity mode", async () => {
    state.practitionerId = null;
    state.practitionerRequired = true;
    const h = await saveAndRefuse("conflict", "x");
    expect(editCalls).toHaveLength(0);
    expect(h.textContent).toContain("Choose a practitioner.");
  });
});

const setInput = (h: HTMLElement, testId: string, value: string) => {
  const el = h.querySelector<HTMLInputElement>(`[data-testid="${testId}"]`)!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const button = (h: HTMLElement, text: string) => [...h.querySelectorAll("button")].find((b) => b.textContent?.includes(text))!;
const save = (h: HTMLElement) => act(async () => h.querySelector<HTMLButtonElement>('[data-testid="edit-save"]')!.click());

describe("EditAppointmentDialog same-day warning", () => {
  const warning = {
    localDate: "2099-01-01",
    timezone: "America/Toronto",
    proposed: { startsAt: "2099-01-01T18:00:00.000Z", durationMinutes: 15 },
    existing: [{ startsAt: "2099-01-01T21:00:00.000Z", durationMinutes: 45, serviceName: "Electrolysis 45" }],
    ack: "ack-1",
  };
  it("shows the booking warning and saves again with its acknowledgement", async () => {
    const h = await saveAndRefuse("same_day", "x", warning);
    expect(h.querySelector('[data-testid="same-day-warning"]')?.textContent).toContain("Electrolysis 45");
    await act(async () => button(h, "Keep both appointments").click());
    expect(editCalls.map((c) => (c as { sameDayAck: string | null }).sameDayAck)).toEqual([null, "ack-1"]);
  });
  it("Escape closes only the warning", async () => {
    const behind = vi.fn();
    window.addEventListener("keydown", behind);
    const h = await saveAndRefuse("same_day", "x", warning);
    act(() => void document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    window.removeEventListener("keydown", behind);
    expect(h.querySelector('[data-testid="same-day-warning"]')).toBeNull();
    expect(h.querySelector('[data-testid="edit-save"]')).not.toBeNull();
    expect(behind).not.toHaveBeenCalled();
  });
});

describe("EditAppointmentDialog clock changes", () => {
  it("cannot save a repeated time until one is chosen, then sends the choice", async () => {
    const h = await saveAndRefuse("conflict", "x");
    setInput(h, "edit-date", "2027-11-07");
    setInput(h, "edit-time", "01:30");
    expect(h.textContent).toContain("happens twice");
    expect(h.querySelector<HTMLButtonElement>('[data-testid="edit-save"]')!.disabled).toBe(true);
    act(() => button(h, "(second)").click());
    await save(h);
    expect(editCalls.at(-1)).toMatchObject({ localDate: "2027-11-07", localTime: "01:30", occurrence: "second" });
    setInput(h, "edit-time", "09:00");
    await save(h);
    expect(editCalls.at(-1)).toMatchObject({ localTime: "09:00", occurrence: null });
  });
  it("an open time picked inside the repeated hour keeps its own hour", async () => {
    const h = await saveAndRefuse("not_offered", "x");
    setInput(h, "edit-date", "2027-11-07");
    setInput(h, "edit-time", "09:00");
    await save(h);
    act(() => button(h, "1:00 AM").click());
    await save(h);
    expect(editCalls.at(-1)).toMatchObject({ localTime: "01:00", occurrence: "second" });
  });
});
