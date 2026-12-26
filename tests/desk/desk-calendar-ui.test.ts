// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StudioClockProvider } from "@/components/studio-clock";
import type { StudioClock } from "@/lib/booking/studio-clock";
import * as deskTime from "@/lib/desk/time";
import { DeskCalendar } from "@/app/(desk)/desk/DeskCalendar";
import type { DeskScheduleRow } from "@/lib/desk/read";
const { contact, push } = vi.hoisted(() => ({ contact: vi.fn(), push: vi.fn() }));
vi.mock("@/app/(desk)/desk/contact-actions", () => ({ getDeskAppointmentContactAction: contact }));
vi.mock("@/app/(desk)/desk/booking-actions", () => ({
  getDeskBookingOptionsAction: vi.fn(), findDeskOpeningsAction: vi.fn(), bookDeskOpeningAction: vi.fn(), searchDeskBookingClientsAction: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, refresh: vi.fn() }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const date = "2099-06-15";
const maya = { id: "maya", name: "Maya" };
const chloe = { id: "chloe", name: "Chloe" };
const booking = { timezone: "America/Toronto", studioId: "studio", services: [], practitioners: [maya, chloe] };
const visit: DeskScheduleRow = {
  appointmentId: "visit-1", startsAt: date+"T14:00:00Z", endsAt:date+"T14:15:00Z", status:"confirmed", durationMinutes:15,
  studioTimezone:booking.timezone, practitionerId:maya.id, practitionerName:maya.name, practitionerColor:"teal", clientName:"Sam Rowan", serviceName:"Short visit",
};
const adjacent = { ...visit, appointmentId:"visit-2", startsAt:date+"T14:15:00Z", endsAt:date+"T14:30:00Z", clientName:"Ari Brook" };
let root: Root;
let el: HTMLDivElement;
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  Element.prototype.scrollIntoView = vi.fn();
  el=document.createElement("div"); document.body.append(el); root=createRoot(el);
});
afterEach(() => { act(() => root.unmount()); el.remove(); vi.unstubAllGlobals(); });
function render(view: "day" | "week" | "month", rows = [visit, adjacent]) {
  act(() => root.render(createElement(DeskCalendar, { studioId:"studio", today:date, date, view, timezone:booking.timezone, booking, rows })));
}
function buttons() { return Array.from(el.querySelectorAll("button")); }

describe("receptionist appointment details", () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it("opens and closes details without formatting the unchanged week again", async () => {
    contact.mockResolvedValue({ ok: true, phone: null, email: null });
    const format = vi.spyOn(deskTime, "formatStudioTime");
    render("week");
    expect(format).toHaveBeenCalledWith(adjacent.startsAt, booking.timezone);
    format.mockClear();
    await act(async () => buttons().find(b => b.title.includes(visit.clientName))!.click());
    expect(el.querySelector("dialog")?.textContent).toContain(visit.clientName);
    act(() => el.querySelector<HTMLButtonElement>("dialog button")!.click());
    expect(el.querySelector("dialog")).toBeNull();
    expect(format).not.toHaveBeenCalled();
  });

  it("uses a refreshed studio clock in the week and open dialog even with the same rows", async () => {
    contact.mockResolvedValue({ ok: true, phone: null, email: null });
    const timezone = "Etc/UTC";
    const rows = [{ ...visit, studioTimezone: timezone }];
    const options = { ...booking, timezone };
    const show = (minutes: number) => {
      const clock: StudioClock = { timeZone: timezone, until: Date.UTC(2100, 0), offsets: [[Date.UTC(2099, 0), minutes]] };
      const provider = {
        clock,
        children: createElement(DeskCalendar, { studioId: "studio", today: date, date, view: "week", timezone, booking: options, rows }),
      };
      act(() => root.render(createElement(StudioClockProvider, provider)));
    };
    show(60);
    const card = () => buttons().find(b => b.title.includes(visit.clientName))!;
    expect(card().title).toContain("3:00 PM");
    await act(async () => card().click());
    expect(el.querySelector("dialog")?.textContent).toContain("3:00 PM");
    show(120);
    expect(card().title).toContain("4:00 PM");
    expect(el.querySelector("dialog")?.textContent).toContain("4:00 PM");
    expect(contact).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["cancelled", { ...visit, status: "cancelled" as const }],
    ["replaced", adjacent],
    ["moved to a hidden practitioner", { ...visit, practitionerId: chloe.id, practitionerName: chloe.name }],
  ] as const)("discards details when a refreshed visit is %s", async (_, replacement) => {
    contact.mockResolvedValue({ ok: true, phone: "555-0100", email: null });
    render("week", [visit]);
    act(() => el.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[1].click());
    await act(async () => buttons().find(b => b.title.includes(visit.clientName))!.click());
    render("week", [{ ...visit, serviceName: "Updated service" }]);
    expect(el.querySelector("dialog")?.textContent).toContain("Updated service");
    expect(el.querySelector("dialog")?.textContent).toContain("555-0100");
    render("week", [replacement]);
    expect(el.querySelector("dialog")).toBeNull();
    expect(el.textContent).not.toContain(visit.clientName);
    expect(contact).toHaveBeenCalledTimes(1);
  });

  it("reads contact again on reopen and ignores a late reply from the first open", async () => {
    const first = Promise.withResolvers<{ ok: boolean; phone: string }>();
    contact.mockReturnValueOnce(first.promise).mockRejectedValueOnce(new Error("offline"));
    render("week");
    const open = () => buttons().find(b => b.title.includes(visit.clientName))!.click();
    act(open);
    expect(el.querySelector("dialog [role=status]")?.textContent).toContain("Loading contact details");
    act(() => el.querySelector<HTMLButtonElement>("dialog button")!.click());
    await act(async () => open());
    expect(contact).toHaveBeenCalledTimes(2);
    await act(async () => first.resolve({ ok: true, phone: "555-0100" }));
    expect(el.querySelector("dialog [role=alert]")?.textContent).toBe("Contact details are unavailable.");
    expect(el.textContent).not.toContain("555-0100");
  });
});

describe("receptionist calendar interactions", () => {
  it("shows names and per-practitioner counts, filters the agenda, and retrieves only the opened visit's contacts", async () => {
    contact.mockResolvedValue({ ok:true, phone:"555-0100", email:"sam@example.com" });
    render("month");
    const cell = el.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')!;
    expect(cell.getAttribute("aria-label")).toContain("2 visits, Maya 2, Chloe 0");
    expect(contact).not.toHaveBeenCalled();
    const checkbox = el.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    act(() => checkbox.click());expect(el.textContent).not.toContain(visit.clientName);
    act(() => checkbox.click());
    await act(async () => buttons().find(b => b.getAttribute("aria-label")?.includes(visit.clientName))!.click());
    expect(contact).toHaveBeenCalledExactlyOnceWith({ studioId:"studio", appointmentId:visit.appointmentId });
    expect(el.querySelector("dialog")?.textContent).toContain("sam@example.com");
    act(() => buttons().find(b => b.textContent === "Close")!.click());expect(el.textContent).not.toContain("sam@example.com");
  });
  it("renders adjacent quarter-hour appointments at their occupied height, both using the full column", () => {
    render("day");
    const cards = buttons().filter(b => b.title.includes("Short visit"));
    expect(cards.map(b => b.style.height)).toEqual(["15px","15px"]);
    expect(cards[0].style.width).toBe(cards[1].style.width);
    expect(cards[0].style.width).toContain("100%");
    expect(parseInt(cards[1].style.top) - parseInt(cards[0].style.top)).toBe(15);
  });
  it("keeps old practitioners' appointments visible and limits booking cells to current practitioners", () => {
    render("day", [{ ...visit, practitionerId:"former", practitionerName:"Former practitioner" }]);
    expect(buttons().some(b => b.title.includes("Former practitioner"))).toBe(true);
    expect(buttons().some(b => b.getAttribute("aria-label")?.startsWith("Find an opening with Former"))).toBe(false);
  });
});
