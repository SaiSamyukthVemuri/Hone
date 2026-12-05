// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeskCalendar } from "@/app/(desk)/desk/DeskCalendar";
import type { DeskScheduleRow } from "@/lib/desk/read";
import type { DeskBookingOptions } from "@/lib/desk/booking";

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
const booking: DeskBookingOptions = { timezone: "America/Toronto", studioId: "studio", services: [], practitioners: [maya, chloe] };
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
// 14:20Z is 10:20 in Toronto on the rendered day: 9 AM has ended, 10 AM still has 10:30 and 10:45 ahead.
const nowIso = date + "T14:20:00Z";
function render(view: "day" | "week" | "month", rows = [visit, adjacent], extra: { date?: string; booking?: typeof booking } = {}) {
  act(() => root.render(createElement(DeskCalendar, { studioId:"studio", today:date, nowIso, date: extra.date ?? date, view,
    timezone:booking.timezone, booking: extra.booking ?? booking, rows })));
}
const slots = () => buttons().filter(b => b.hasAttribute("data-bookable-slot")).map(b => b.getAttribute("aria-label"));
function buttons() { return Array.from(el.querySelectorAll("button")); }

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

  it("draws each appointment in its practitioner's colour and keeps the name beside it", () => {
    render("day", [visit, { ...adjacent, practitionerId: chloe.id, practitionerName: chloe.name, practitionerColor: "rose" }]);
    const cards = buttons().filter(b => b.title.includes("Short visit"));
    expect(cards.map(b => b.querySelector("[data-practitioner-color]")?.getAttribute("data-practitioner-color"))).toEqual(["teal", "rose"]);
    // Colour is never the only cue: each card's accessible name ends with its practitioner.
    expect(cards.map(b => b.getAttribute("aria-label")?.split(" · ").at(-1))).toEqual(["Maya", "Chloe"]);
    render("month");
    const agenda = buttons().filter(b => b.getAttribute("aria-label")?.includes(visit.clientName))[0];
    expect(agenda.querySelector("[data-practitioner-color]")?.getAttribute("data-practitioner-color")).toBe("teal");
    expect(agenda.textContent).toContain("Maya");
  });
  it("never shows a guessed colour for a practitioner whose colour the desk has not been given", () => {
    render("day");
    const filters = Array.from(el.querySelectorAll("fieldset label"));
    const swatch = (name: string) => filters.find(l => l.textContent?.includes(name))?.querySelector("[data-practitioner-color]")?.getAttribute("data-practitioner-color");
    expect(swatch("Maya")).toBe("teal");
    expect(swatch("Chloe")).toBeUndefined();
  });
  it("offers only time cells still ahead of now, starting at the next quarter hour", () => {
    render("day");
    const maya10 = "Find an opening with Maya on 2099-06-15 from 10:30 AM";
    expect(slots()).not.toContain("Find an opening with Maya on 2099-06-15 from 9:00 AM");
    expect(slots()).toContain(maya10);
    expect(slots()).toContain("Find an opening with Chloe on 2099-06-15 from 11:00 AM");
    render("day", [visit, adjacent], { date: "2099-06-16" });
    expect(slots()).toContain("Find an opening with Maya on 2099-06-16 from 9:00 AM");
    render("day", [visit, adjacent], { date: "2099-06-14" });
    expect(slots()).toEqual([]);
  });
  it("opens the existing finder pre-filled with the tapped practitioner, day and time", () => {
    const withService = { ...booking, services: [{ id: "svc", name: "Electrolysis", durationMinutes: 30 }] };
    render("day", [visit, adjacent], { date: "2099-06-16", booking: withService });
    act(() => buttons().find(b => b.getAttribute("aria-label") === "Find an opening with Chloe on 2099-06-16 from 2:00 PM")!.click());
    const panel = el.querySelector('section[aria-label="Desk booking"]')!;
    const practitioner = [...panel.querySelectorAll("select")].find(s => s.querySelector('option[value="chloe"]'))!;
    expect(practitioner.value).toBe("chloe");
    expect(panel.querySelector<HTMLInputElement>('input[type="time"]')!.value).toBe("14:00");
    expect([...panel.querySelectorAll<HTMLInputElement>('input[type="date"]')].map(i => i.value)).toEqual(["2099-06-16", "2099-06-16"]);
  });
});
