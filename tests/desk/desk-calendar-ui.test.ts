// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeskCalendar } from "@/app/(desk)/desk/DeskCalendar";
import { TOUCH_HOLD_MS, TOUCH_SLOP_PX } from "@/app/(desk)/desk/DeskTimeGrid";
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
// 12:00Z is 08:00 in Toronto, before the grid's first hour, so every rendered quarter is ahead of now unless a test says otherwise.
function render(view: "day" | "week" | "month", rows = [visit, adjacent], extra: { date?: string; nowIso?: string; booking?: DeskBookingOptions } = {}) {
  act(() => root.render(createElement(DeskCalendar, { studioId:"studio", today:date, nowIso: extra.nowIso ?? date+"T12:00:00Z", date: extra.date ?? date, view,
    timezone:booking.timezone, booking: extra.booking ?? booking, rows })));
}
const labels = (selector: string) => Array.from(el.querySelectorAll(selector)).map(b => b.getAttribute("aria-label"));
function buttons() { return Array.from(el.querySelectorAll("button")); }

describe("receptionist calendar interactions", () => {
  it("shows names and per-practitioner counts, filters the agenda, and retrieves only the opened visit's contacts", async () => {
    contact.mockResolvedValue({ ok:true, phone:"•••0100", email:"•••@ex…com" });
    render("month");
    const cell = el.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')!;
    expect(cell.getAttribute("aria-label")).toContain("2 visits, Maya 2, Chloe 0");
    expect(contact).not.toHaveBeenCalled();
    const checkbox = el.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    act(() => checkbox.click());expect(el.textContent).not.toContain(visit.clientName);
    act(() => checkbox.click());
    await act(async () => buttons().find(b => b.getAttribute("aria-label")?.includes(visit.clientName))!.click());
    expect(contact).toHaveBeenCalledExactlyOnceWith({ studioId:"studio", appointmentId:visit.appointmentId });
    expect(el.querySelector('dialog[aria-labelledby="desk-visit-title"]')?.textContent).toContain("•••@ex…com");
    act(() => buttons().find(b => b.textContent === "Close")!.click());expect(el.textContent).not.toContain("•••@ex…com");
  });
  it("shows the full client and practitioner names in Week before any details are opened", () => {
    render("week", [{ ...visit, clientName: "Alexandria Catherine Rowan-Santiago" }]);
    const card = buttons().find(b => b.title.includes("Alexandria"))!;
    expect(card.textContent).toContain("Alexandria Catherine Rowan-Santiago");
    expect(card.textContent).toContain("Maya");
    expect(card.textContent).toContain("Short visit");
    expect(card.querySelector("strong")?.className).not.toContain("truncate");
    expect(contact).not.toHaveBeenCalled();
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
  it("offers no time that has already passed, by quarter or by touch cell", () => {
    // 14:20Z is 10:20 in Toronto: 9 AM and 10:00-10:15 have passed; 10:30 is the first quarter ahead.
    render("day", [], { nowIso: date + "T14:20:00Z" });
    const quarters = labels("button[data-desk-slot]:not([data-desk-hour-cell])").filter(l => l?.includes("Maya"));
    expect(quarters).not.toContain(`Find an opening with Maya on ${date} from 9:00 AM`);
    expect(quarters).not.toContain(`Find an opening with Maya on ${date} from 10:15 AM`);
    expect(quarters[0]).toBe(`Find an opening with Maya on ${date} from 10:30 AM`);
    expect(labels("button[data-desk-hour-cell]").filter(l => l?.includes("Maya"))[0]).toBe(`Find an opening with Maya on ${date} from 10:30 AM`);
    render("day", [], { date: "2099-06-14", nowIso: date + "T14:20:00Z" });
    expect(labels("button[data-desk-slot]")).toEqual([]);
    render("day", [], { date: "2099-06-16", nowIso: date + "T14:20:00Z" });
    expect(labels("button[data-desk-hour-cell]")[0]).toBe("Find an opening with Maya on 2099-06-16 from 9:00 AM");
  });
  it("gives a touch screen one marked 60px cell per hour that books its first free quarter", () => {
    render("day", [visit, adjacent], { booking: { ...booking, services: [{ id: "svc", name: "Electrolysis", durationMinutes: 15 }] } });
    // Maya is busy 10:00-10:30; her 10 AM touch cell books 10:30. The quarter cells are mouse-only, the hour cell touch-only (CSS pointer media).
    const cell = el.querySelector<HTMLButtonElement>(`button[data-desk-hour-cell][aria-label="Find an opening with Maya on ${date} from 10:30 AM"]`)!;
    expect(cell.className).toMatch(/\bhidden\b.*pointer-coarse:block|pointer-coarse:block.*\bhidden\b/);
    expect(cell.className).toContain("row-span-4");
    expect(cell.parentElement!.className).toContain("h-[60px]");
    expect(cell.textContent).toBe("+ Book");
    for (const quarter of el.querySelectorAll("button[data-desk-slot]:not([data-desk-hour-cell])")) expect(quarter.className).toContain("pointer-coarse:hidden");
    act(() => cell.click());
    // The tap opens the booking panel in its exact-time mode for Maya at 10:30 (the same path a quarter click takes).
    expect(el.querySelector('section[aria-label="Desk booking"] h2')?.textContent).toBe("Book appointment");
    expect(el.querySelector('section[aria-label="Desk booking"]')?.textContent).toContain(`Maya · ${date} · 10:30`);
  });
  describe("drag to book", () => {
    // jsdom has no layout: every rectangle is at 0, so a pointer's clientY is its minute offset from the grid's first hour (9 AM).
    const pointer = (target: Element, type: string, init: { y: number; x?: number; pointerType: string; pointerId?: number }) => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: init.x ?? 5, clientY: init.y, button: 0 });
      Object.defineProperties(event, { pointerType: { value: init.pointerType }, pointerId: { value: init.pointerId ?? 1 } });
      act(() => { target.dispatchEvent(event); });
    };
    const withService = { ...booking, services: [{ id: "short", name: "Short", durationMinutes: 15 }, { id: "svc", name: "Long visit", durationMinutes: 45 }] };
    const chloeCell = () => el.querySelector(`button[data-desk-hour-cell][aria-label^="Find an opening with Chloe"]`)!;
    const panelText = () => el.querySelector('section[aria-label="Desk booking"]')?.textContent ?? "";
    beforeEach(() => {
      Element.prototype.setPointerCapture = vi.fn();
      Element.prototype.releasePointerCapture = vi.fn();
    });
    afterEach(() => { vi.useRealTimers(); });

    it("books the dragged range with a mouse, choosing the service of that length", () => {
      render("day", [], { booking: withService });
      const cell = el.querySelector(`button[data-desk-slot][aria-label="Find an opening with Chloe on ${date} from 1:00 PM"]`)!;
      pointer(cell, "pointerdown", { y: 240, pointerType: "mouse" });
      pointer(cell, "pointermove", { y: 270, pointerType: "mouse" });
      expect(el.querySelector(".bg-sky-200\\/70"), "the dragged range is drawn").not.toBeNull();
      pointer(cell, "pointerup", { y: 270, pointerType: "mouse" });
      expect(panelText()).toContain(`Chloe · ${date} · 13:00`);
      expect(el.querySelector<HTMLSelectElement>('section[aria-label="Desk booking"] select')?.value).toBe("svc");
    });

    it("books the dragged range with a finger after a long press, and keeps a quick tap a tap", () => {
      vi.useFakeTimers();
      render("day", [], { booking: withService });
      // Press at 1:15 PM (the hour cell's own tap would book 1:00), hold, drag to 1:45.
      pointer(chloeCell(), "pointerdown", { y: 255, pointerType: "touch" });
      act(() => { vi.advanceTimersByTime(TOUCH_HOLD_MS - 1); });
      expect(el.querySelector(".bg-sky-200\\/70"), "no drag before the hold completes").toBeNull();
      act(() => { vi.advanceTimersByTime(1); });
      expect(el.querySelector(".bg-sky-200\\/70"), "the hold starts a drag").not.toBeNull();
      pointer(chloeCell(), "pointermove", { y: 285, pointerType: "touch" });
      pointer(chloeCell(), "pointerup", { y: 285, pointerType: "touch" });
      act(() => (chloeCell() as HTMLButtonElement).click()); // the browser's click after the lift must not book a second time
      expect(panelText()).toContain(`Chloe · ${date} · 13:15`);
      expect(el.querySelector<HTMLSelectElement>('section[aria-label="Desk booking"] select')?.value).toBe("svc");
      // A quick tap later is still a tap: it books the hour's first free quarter with the default service.
      act(() => { vi.advanceTimersByTime(1000); });
      act(() => (el.querySelector(`button[data-desk-hour-cell][aria-label="Find an opening with Chloe on ${date} from 3:00 PM"]`) as HTMLButtonElement).click());
      expect(panelText()).toContain(`Chloe · ${date} · 15:00`);
    });

    it("lets a finger that moves before the hold scroll the page, and books nothing", () => {
      vi.useFakeTimers();
      render("day", [], { booking: withService });
      const touchmove = new Event("touchmove", { bubbles: true, cancelable: true });
      pointer(chloeCell(), "pointerdown", { y: 240, pointerType: "touch" });
      pointer(chloeCell(), "pointermove", { y: 240 + TOUCH_SLOP_PX + 5, pointerType: "touch" });
      act(() => { vi.advanceTimersByTime(TOUCH_HOLD_MS * 2); });
      chloeCell().dispatchEvent(touchmove);
      expect(touchmove.defaultPrevented, "the page keeps its scroll").toBe(false);
      expect(el.querySelector(".bg-sky-200\\/70")).toBeNull();
      pointer(chloeCell(), "pointerup", { y: 300, pointerType: "touch" });
      expect(el.querySelector('section[aria-label="Desk booking"]')).toBeNull();
    });

    it("takes the page's touch scroll only while a held drag is in progress", () => {
      vi.useFakeTimers();
      render("day", [], { booking: withService });
      pointer(chloeCell(), "pointerdown", { y: 240, pointerType: "touch" });
      act(() => { vi.advanceTimersByTime(TOUCH_HOLD_MS); });
      const during = new Event("touchmove", { bubbles: true, cancelable: true });
      chloeCell().dispatchEvent(during);
      expect(during.defaultPrevented).toBe(true);
      pointer(chloeCell(), "pointerup", { y: 240, pointerType: "touch" });
      const after = new Event("touchmove", { bubbles: true, cancelable: true });
      chloeCell().dispatchEvent(after);
      expect(after.defaultPrevented).toBe(false);
    });

    it("refuses a drag that reaches into time already past", () => {
      render("day", [], { booking: withService, nowIso: date + "T15:20:00Z" }); // 11:20 in Toronto
      const cell = el.querySelector(`button[data-desk-slot][aria-label="Find an opening with Chloe on ${date} from 11:30 AM"]`)!;
      pointer(cell, "pointerdown", { y: 150, pointerType: "mouse" });
      pointer(cell, "pointerup", { y: 90, pointerType: "mouse" }); // up to 10:30, before now
      expect(el.querySelector('section[aria-label="Desk booking"]')).toBeNull();
    });
  });

  it("colours each card by its own practitioner and draws no dot for a colour the desk was not given", () => {
    render("day", [visit, { ...adjacent, practitionerId: chloe.id, practitionerName: chloe.name, practitionerColor: "rose" }],
      { booking: { ...booking, practitioners: [{ ...maya, color: "teal" }, chloe, { id: "nova", name: "Nova" }] } });
    const cards = buttons().filter(b => b.title.includes("Short visit"));
    expect(cards.map(b => b.querySelector("[data-practitioner-color]")?.getAttribute("data-practitioner-color"))).toEqual(["teal", "rose"]);
    expect(cards.map(b => b.getAttribute("aria-label")?.split(" · ").at(-1))).toEqual(["Maya", "Chloe"]);
    const filter = (name: string) => Array.from(el.querySelectorAll("label")).find(l => l.textContent?.includes(name));
    expect(filter("Nova")?.querySelector("[data-practitioner-color]"), "unknown colour: no dot").toBeNull();
    expect(filter("Maya")?.querySelector("[data-practitioner-color]")?.getAttribute("data-practitioner-color")).toBe("teal");
  });
});
