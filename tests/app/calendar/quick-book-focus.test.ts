// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QuickBookDrawer, type QuickBookClient } from "@/app/(app)/calendar/QuickBookDrawer";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/app/(app)/calendar/actions", () => ({
  bookAppointmentForClientAction: vi.fn(),
  createClientForCalendarBookingAction: vi.fn(),
  fetchLastServiceForClientAction: vi.fn(),
}));
vi.mock("@/app/(app)/clients/[id]/booking-actions", () => ({
  fetchSlotsForClientBookingAction: vi.fn(async () => ({ ok: true, slots: [] })),
  fetchEligiblePractitionersAction: vi.fn(async () => ({ ok: true, practitioners: [] })),
}));

let root: Root;
let host: HTMLDivElement;
let opener: HTMLButtonElement;
const close = vi.fn();

async function render(open: boolean, clients: QuickBookClient[] = []) {
  await act(async () =>
    root.render(createElement(QuickBookDrawer, {
      open, draft: { localDate: "2040-02-05", localTime: "10:00" }, clients, services: [],
      studioTimezone: "America/Toronto", timeFormat: "24h", practitionerCapacityEnabled: false,
      isOwner: true, currentPractitionerId: "owner", currentPractitionerName: "Owner", onClose: close,
    })),
  );
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
}

const panel = () => host.querySelector<HTMLElement>('[role="dialog"] > [tabindex="-1"]')!;
const stops = () => [...panel().querySelectorAll<HTMLElement>("a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled])")];

function tab(shiftKey = false): boolean {
  const event = new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true });
  act(() => void document.activeElement!.dispatchEvent(event));
  return event.defaultPrevented;
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  close.mockReset();
  opener = document.createElement("button");
  host = document.createElement("div");
  document.body.append(opener, host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
});

describe("Quick Book keeps keyboard focus", () => {
  it("keeps the active search and uses refreshed clients even when their ids stay the same", async () => {
    const client = { id: "1", name: "Alex", preferred_name: "Zoë", email: null, phone: null, pronouns: null };
    await render(true, [client]);
    const field = host.querySelector<HTMLInputElement>('input[type="search"]')!;
    field.focus();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, "zoe");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(host.querySelector("ul")?.textContent).toContain("Zoë");
    await render(true, [{ ...client, preferred_name: "Sam" }]);
    expect(host.textContent).toContain("No clients match.");
    await render(true, [{ ...client, name: "Zoë Lake", preferred_name: null }]);
    expect(host.querySelector("ul")?.textContent).toContain("Zoë Lake");
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe("zoe");
  });

  it("moves it into the panel on open and back to the opener on close", async () => {
    opener.focus();
    await render(true);
    expect(document.activeElement).toBe(panel());
    await render(false);
    expect(document.activeElement).toBe(opener);
  });

  it("wraps Tab from the last control to the first, and Shift+Tab back", async () => {
    await render(true);
    const first = stops()[0];
    const last = stops().at(-1)!;
    last.focus();
    expect(tab()).toBe(true);
    expect(document.activeElement).toBe(first);
    expect(tab(true)).toBe(true);
    expect(document.activeElement).toBe(last);
  });

  it("brings focus back when it is outside the panel, and leaves ordinary steps to the browser", async () => {
    await render(true);
    opener.focus();
    tab();
    expect(document.activeElement).toBe(stops()[0]);
    expect(tab()).toBe(false);
  });

  it("Escape closes it", async () => {
    await render(true);
    act(() => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(close).toHaveBeenCalledTimes(1);
  });
});
