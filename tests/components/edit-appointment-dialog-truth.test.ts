// @vitest-environment jsdom
import { afterEach, beforeAll, afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SVC = "1a0c1a2e-1111-4222-8333-444455556666";
const ME = "9b0c1a2e-1111-4222-8333-444455556666";
const m = vi.hoisted(() => ({ load: vi.fn(), slots: vi.fn(), edit: vi.fn() }));
vi.mock("@/app/(app)/calendar/edit-appointment-actions", () => ({ loadEditAppointmentAction: m.load, loadEditSlotsAction: m.slots, editAppointmentAction: m.edit }));
import EditAppointmentDialog from "@/app/(app)/calendar/EditAppointmentDialog";

const context = (over: object = {}) => ({
  ok: true,
  context: {
    appointment: {
      id: "a", startsAt: "2099-01-20T18:00:00.000Z", endsAt: "2099-01-20T18:15:00.000Z", durationMinutes: 15, serviceId: SVC, practitionerId: ME,
      notes: null, notesFingerprint: "d41d8cd98f00b204e9800998ecf8427e", clientName: "Synthetic Client",
    },
    timezone: "America/Toronto", timeFormat: "12h", today: "2098-12-31", isOwner: true, practitionerRequired: true,
    services: [{ id: SVC, name: "Synthetic 15", defaultDurationMinutes: 15, priceCents: 5000, practitionerIds: null }],
    practitioners: [{ id: ME, displayName: "Practitioner Me" }], customPricing: null, shapeLockedReason: null, ...over,
  },
});
const CONFLICT = { ok: false, code: "conflict", error: "Synthetic conflict." };
const slot = (i: number) => ({ start: new Date(Date.UTC(2099, 0, 20, 12, i * 45)).toISOString(), label: `slot ${i}` });

// Constraint: jsdom has no layout, and the focus trap skips nodes without an offsetParent.
const layout = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetParent")!;
beforeAll(() => Object.defineProperty(HTMLElement.prototype, "offsetParent", { configurable: true, get(this: HTMLElement) { return this.hidden ? null : this.parentElement; } }));
afterAll(() => Object.defineProperty(HTMLElement.prototype, "offsetParent", layout));

let root: Root;
let host: HTMLElement;
const onClose = vi.fn();
beforeEach(() => {
  vi.resetAllMocks();
  m.load.mockResolvedValue(context());
  m.edit.mockResolvedValue(CONFLICT);
  m.slots.mockResolvedValue({ ok: true, slots: [] });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

async function mount() {
  await act(async () => root.render(createElement(EditAppointmentDialog, { open: true, appointmentId: "a", showPrices: true, onClose, onSaved: () => {} })));
  await act(async () => void (await new Promise((r) => setTimeout(r, 5))));
}
const get = <E extends HTMLElement>(id: string) => host.querySelector<E>(`[data-testid="${id}"]`);
const set = (id: string, value: string) => {
  const el = get<HTMLInputElement>(id)!;
  return act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
    el.dispatchEvent(new Event(el.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
  });
};
const press = (name: string) => act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent === name)!.click());
const save = () => act(async () => get("edit-save")!.click());
const key = (k: string, shiftKey = false) => {
  const e = new KeyboardEvent("keydown", { key: k, shiftKey, bubbles: true, cancelable: true });
  act(() => void document.activeElement!.dispatchEvent(e));
  return e;
};
const times = () => get("edit-alternatives")?.textContent ?? "";

describe("open times after a refused save", () => {
  it.each([
    ["the server could not read them", () => m.slots.mockResolvedValueOnce({ ok: false, error: "Could not load available times." })],
    ["the request failed", () => m.slots.mockRejectedValueOnce(new TypeError("Failed to fetch"))],
  ])("says they could not be loaded when %s, and can try again", async (_label, fail) => {
    fail();
    await mount();
    await set("edit-duration", "60");
    await save();
    expect(times()).toContain("Could not load available times.");
    expect(times()).not.toContain("No times fit");
    m.slots.mockResolvedValue({ ok: true, slots: [slot(1)] });
    await press("Try again");
    expect(times()).toContain("slot 1");
  });
  it("says no times fit only for a list that was read and is empty", async () => {
    await mount();
    await set("edit-duration", "60");
    await save();
    expect(times()).toContain("No times fit this length on this day");
  });
  it("drops an answer that arrives after the form changed", async () => {
    let answer!: (v: unknown) => void;
    m.slots.mockReturnValue(new Promise((r) => (answer = r)));
    await mount();
    await set("edit-duration", "30");
    await save();
    await set("edit-duration", "120");
    await set("edit-date", "2099-01-25");
    await act(async () => answer({ ok: true, slots: [slot(1)] }));
    expect(get("edit-alternatives")).toBeNull();
  });
  it("shows every open time", async () => {
    m.slots.mockResolvedValue({ ok: true, slots: Array.from({ length: 16 }, (_, i) => slot(i)) });
    await mount();
    await set("edit-duration", "30");
    await save();
    expect(get("edit-alternatives")!.querySelectorAll("button")).toHaveLength(16);
  });
});

describe("the price after saving", () => {
  it("is the client's price on the visit's own day", async () => {
    const row = (price_cents: number, effective_from: string) => ({ service_name: "Synthetic 15", price_cents, notes: null, effective_from });
    m.load.mockResolvedValue(context({ customPricing: [row(4000, "2098-01-01"), row(9000, "2099-01-10")] }));
    await mount();
    expect(get("edit-summary-price")!.textContent).toBe("$90.00");
    await set("edit-date", "2099-01-09");
    expect(get("edit-summary-price")!.textContent).toBe("$40.00");
  });
});

describe("a save whose answer was lost", () => {
  it.each([["the connection dropped", new TypeError("Failed to fetch")], ["the answer was broken", new Error("An unexpected response was received from the server.")]])(
    "never claims the change was not saved when %s, and offers the latest details",
    async (_label, lost) => {
      m.edit.mockRejectedValue(lost);
      await mount();
      await set("edit-duration", "30");
      await save();
      expect(get("edit-error")!.textContent).toContain("We couldn't confirm that these changes were saved.");
      expect(get("edit-error")!.textContent).not.toMatch(/couldn't save/i);
      await press("Load the latest details");
      expect(m.load).toHaveBeenCalledTimes(2);
    },
  );
});

describe("typed notes", () => {
  const typed = () => get<HTMLTextAreaElement>("edit-notes")!.value;
  const warning = () => get("confirm-dialog");
  const ways: [string, () => void][] = [
    ["Escape", () => void key("Escape")],
    ["a tap outside", () => act(() => host.querySelector<HTMLButtonElement>('button[aria-hidden="true"]')!.click())],
    ["Close", () => act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click())],
  ];
  it.each(ways)("%s asks first, keeps them on Stay and closes on Leave", async (_label, leave) => {
    await mount();
    await set("edit-notes", "A long typed note");
    leave();
    expect(onClose).not.toHaveBeenCalled();
    expect(warning()!.textContent).toContain("You have unsaved changes");
    await press("Stay");
    expect(warning()).toBeNull();
    expect(typed()).toBe("A long typed note");
    leave();
    await press("Leave");
    expect(onClose).toHaveBeenCalledTimes(1);
  });
  it.each(ways)("CONTROL: %s closes at once when no note was typed", async (_label, leave) => {
    await mount();
    leave();
    expect(warning()).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
  it("Escape in the warning closes only the warning", async () => {
    const behind = vi.fn();
    window.addEventListener("keydown", behind);
    await mount();
    await set("edit-notes", "A long typed note");
    key("Escape");
    key("Escape");
    window.removeEventListener("keydown", behind);
    expect(warning()).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(behind).not.toHaveBeenCalled();
  });
  it("loading the latest details asks before it replaces them", async () => {
    m.edit.mockResolvedValue({ ok: false, code: "stale", error: "Synthetic stale." });
    await mount();
    await set("edit-notes", "A long typed note");
    await save();
    await press("Load the latest details");
    expect(m.load).toHaveBeenCalledTimes(1);
    await press("Stay");
    expect(typed()).toBe("A long typed note");
    await press("Load the latest details");
    await press("Replace my notes");
    expect(m.load).toHaveBeenCalledTimes(2);
    expect(typed()).toBe("");
  });
});

describe("keyboard", () => {
  it("starts on the form's first control, also when the details arrive late", async () => {
    await mount();
    expect(document.activeElement).toBe(get("edit-service"));
    act(() => root.unmount());
    root = createRoot(host);
    let answer!: (v: unknown) => void;
    m.load.mockReturnValue(new Promise((r) => (answer = r)));
    await mount();
    expect(host.contains(document.activeElement)).toBe(true);
    await act(async () => answer(context({ shapeLockedReason: "Synthetic lock." })));
    expect(document.activeElement).toBe(get("edit-practitioner"));
  });
  it("Shift+Tab stays in the form from its first control and from the panel itself", async () => {
    await mount();
    await set("edit-duration", "30");
    const first = host.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!;
    for (const from of [first, host.querySelector<HTMLElement>('[role="dialog"] > div')!]) {
      from.focus();
      expect(key("Tab", true).defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(get("edit-save"));
    }
  });
});

it("prices a staff-only service at the client's own price and labels it in the list", async () => {
  m.load.mockResolvedValue(context({
    services: [{ id: SVC, name: "Patch test", staffOnly: true, defaultDurationMinutes: 15, priceCents: 5000, practitionerIds: null }],
    customPricing: [{ service_name: "Patch test", price_cents: 2500, notes: null, effective_from: "2020-01-01" }],
  }));
  await mount();
  expect([...get<HTMLSelectElement>("edit-service")!.options].map((o) => o.text)).toEqual(["Patch test · Staff only"]);
  expect(host.textContent).toContain("$25.00");
  expect(host.textContent).not.toContain("$50.00");
});
