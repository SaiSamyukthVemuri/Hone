// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { QuickBookDrawer, type QuickBookClient } from "@/app/(app)/calendar/QuickBookDrawer";
import { createClientForCalendarBookingAction, fetchLastServiceForClientAction } from "@/app/(app)/calendar/actions";

vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));
vi.mock("@/app/(app)/clients/[id]/booking-actions", () => ({
  fetchSlotsForClientBookingAction: vi.fn(),
  fetchEligiblePractitionersAction: vi.fn(),
}));
vi.mock("@/app/(app)/calendar/actions", () => ({
  bookAppointmentForClientAction: vi.fn(),
  createClientForCalendarBookingAction: vi.fn(),
  fetchLastServiceForClientAction: vi.fn(async () => ({ ok: true, lastService: null })),
}));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const contact = { email: null, phone: null, pronouns: null };
const match = { ...contact, id: "2", name: "Cleo Lake" };

const render = (clients: QuickBookClient[]) => act(async () => {
  root.render(createElement(QuickBookDrawer, {
    open: true, draft: { localDate: "2040-02-05", localTime: "10:00" }, clients, services: [],
    studioTimezone: "America/Toronto", timeFormat: "24h", practitionerCapacityEnabled: false,
    isOwner: false, currentPractitionerId: "staff", currentPractitionerName: "Staff", onClose: vi.fn(),
  }));
});

const input = (placeholder: string) => host.querySelector<HTMLInputElement>(`input[placeholder="${placeholder}"]`)!;
const type = (placeholder: string, value: string) => act(async () => {
  const field = input(placeholder);
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
});
const click = (label: string) => act(async () => {
  [...host.querySelectorAll("button")].find((button) => button.textContent === label)!.click();
});

it("skips hidden searches after a miss and uses refreshed clients when search returns", async () => {
  let nameReads = 0;
  const other = {
    ...contact,
    id: "1",
    get name() {
      nameReads++;
      return "Alex Reed";
    },
  };
  await render([other]);
  nameReads = 0;
  await type("Find existing client", "cleo");
  expect(host.textContent).toContain("No clients match.");
  expect(nameReads).toBeGreaterThan(0);

  nameReads = 0;
  await click("Add a new client");
  await type("Full name", "C");
  await type("Full name", "Cleo");
  await render([other, match]);
  expect(nameReads).toBe(0);

  await click("Search existing");
  expect(input("Find existing client").value).toBe("cleo");
  expect(host.querySelector("ul")?.textContent).toContain("Cleo Lake");
  expect(host.textContent).not.toContain("Alex Reed");
});

it("keeps the query, matches and draft across tabs, then selects the created client", async () => {
  const created = { ...contact, id: "3", name: "Cleo Moss" };
  vi.mocked(createClientForCalendarBookingAction).mockResolvedValueOnce({ ok: true, client: created });
  await render([{ ...contact, id: "1", name: "Alex Reed" }, match]);
  await type("Find existing client", "cleo");
  const results = host.querySelector("ul")!.textContent;
  expect(results).toContain("Cleo Lake");
  expect(results).not.toContain("Alex Reed");

  await click("Add a new client");
  await type("Full name", created.name);
  await click("Search existing");
  expect(input("Find existing client").value).toBe("cleo");
  expect(host.querySelector("ul")?.textContent).toBe(results);

  await click("Add a new client");
  expect(input("Full name").value).toBe(created.name);
  await click("Add client");
  expect(createClientForCalendarBookingAction).toHaveBeenCalledTimes(1);
  expect(vi.mocked(createClientForCalendarBookingAction).mock.calls[0][0].get("name")).toBe(created.name);
  expect(fetchLastServiceForClientAction).toHaveBeenCalledWith(created.id);
  expect(host.textContent).toContain(created.name);
  await click("Change");
  expect(input("Find existing client").value).toBe("");
  expect(host.querySelector("ul")?.textContent).toContain(created.name);
});
