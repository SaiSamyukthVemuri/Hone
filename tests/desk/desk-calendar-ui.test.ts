// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeskCalendar } from "@/app/(desk)/desk/DeskCalendar";
import { DeskTimeGrid } from "@/app/(desk)/desk/DeskTimeGrid";
import { SLOT_TOUCH_HOLD_MS as TOUCH_HOLD_MS, SLOT_TOUCH_SLOP_PX as TOUCH_SLOP_PX } from "@/components/calendar/slot-selection";
import { HOUR_START, ROW_HEIGHT_PX } from "@/lib/calendar/grid-geometry";
import { bookDeskOpeningAction, findDeskOpeningsAction, searchDeskBookingClientsAction } from "@/app/(desk)/desk/booking-actions";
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
const booking: DeskBookingOptions = { timezone: "America/Toronto", studioId: "studio", services: [{ id: "svc0", name: "Visit", durationMinutes: 30 }], practitioners: [maya, chloe] };
const findOpenings = vi.mocked(findDeskOpeningsAction);
const HOURLY = ["09:00", "10:00", "11:00", "12:00", "13:00", "14:00", "15:00", "16:00"];
/** The server's candidate starts, per practitioner (default: on the hour from a 9:00 opening), for every requested date. */
function serveOpenings(times: Record<string, string[]> = {}, extra: { limited?: true } = {}) {
  findOpenings.mockImplementation(async input => {
    const openings = [];
    for (let d = input.fromDate; d <= input.toDate; d = new Date(Date.parse(d + "T12:00:00Z") + 864e5).toISOString().slice(0, 10)) {
      for (const p of input.practitionerIds) for (const t of times[p] ?? HOURLY) {
        openings.push({ date: d, localTime: t, start: `${d}T${t}:00Z`, end: `${d}T${t}:00Z`, practitionerId: p, practitionerName: p, serviceId: input.serviceId });
      }
    }
    return { ok: true as const, openings, ...extra };
  });
}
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
  serveOpenings();
  el=document.createElement("div"); document.body.append(el); root=createRoot(el);
});
afterEach(() => { act(() => root.unmount()); el.remove(); vi.unstubAllGlobals(); });
// 12:00Z is 08:00 in Toronto, before the grid's first hour, so every rendered quarter is ahead of now unless a test says otherwise.
async function render(view: "day" | "week" | "month", rows = [visit, adjacent], extra: { date?: string; nowIso?: string; booking?: DeskBookingOptions } = {}) {
  await act(async () => root.render(createElement(DeskCalendar, { studioId:"studio", today:date, nowIso: extra.nowIso ?? date+"T12:00:00Z", date: extra.date ?? date, view,
    timezone:booking.timezone, booking: extra.booking ?? booking, rows })));
}
const labels = (selector: string) => Array.from(el.querySelectorAll(selector)).map(b => b.getAttribute("aria-label"));
function buttons() { return Array.from(el.querySelectorAll("button")); }

describe("receptionist calendar interactions", () => {
  it("shows names and per-practitioner counts, filters the agenda, and retrieves only the opened visit's contacts", async () => {
    contact.mockResolvedValue({ ok:true, phone:"•••0100", email:"•••@ex…com" });
    await render("month");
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
  it("shows the full client and practitioner names in Week before any details are opened", async () => {
    await render("week", [{ ...visit, clientName: "Alexandria Catherine Rowan-Santiago" }]);
    const card = buttons().find(b => b.title.includes("Alexandria"))!;
    expect(card.textContent).toContain("Alexandria Catherine Rowan-Santiago");
    expect(card.textContent).toContain("Maya");
    expect(card.textContent).toContain("Short visit");
    expect(card.querySelector("strong")?.className).not.toContain("truncate");
    expect(contact).not.toHaveBeenCalled();
  });
  it("places adjacent quarter-hour appointments as the owner Calendar does: one row tall at least, side by side", async () => {
    await render("day");
    const cards = buttons().filter(b => b.title.includes("Short visit"));
    // The owner grid's placement (lib/calendar/grid-geometry): 1px a minute from HOUR_START, never shorter than a row less 2px.
    const face = (b: HTMLElement) => b.querySelector<HTMLElement>("[data-desk-card-face]")!;
    expect(cards.map(b => face(b).style.height)).toEqual([`${ROW_HEIGHT_PX - 2}px`, `${ROW_HEIGHT_PX - 2}px`]);
    // Only the visit's real 15 minutes takes a press (the drawn face never does).
    expect(cards.map(b => b.style.height)).toEqual(["15px", "15px"]);
    expect(cards.map(b => parseInt(b.style.top))).toEqual([(10 - HOUR_START) * 60, (10 - HOUR_START) * 60 + 15]);
    // Their drawn boxes overlap, so they share the column in two lanes, exactly like the owner's cards.
    expect(cards.map(b => [b.style.left, b.style.right])).toEqual([["calc(0% + 4px)", "calc(50% + 4px)"], ["calc(50% + 4px)", "calc(0% + 4px)"]]);
  });
  it("draws through the owner Calendar's grid: its time rail, column frame, hour lines and today wash", async () => {
    await render("day", [], { nowIso: date + "T12:00:00Z" });
    const grid = el.querySelector('[aria-label="Appointment time grid"]')!;
    expect(grid.querySelector("[data-calendar-time-rail]")?.textContent).toMatch(/^6 AM7 AM.*10 PM$/);
    const columns = [...grid.querySelectorAll<HTMLElement>("[data-desk-column]")];
    expect(columns.map(c => c.dataset.practitionerId)).toEqual([maya.id, chloe.id]);
    for (const column of columns) {
      expect(column.className).toContain("relative border-l border-neutral-300");
      expect(column.querySelector(".bg-sky-200\\/60"), "today's wash").not.toBeNull();
      expect(column.className).toContain("[-webkit-touch-callout:none]");
      expect(column.className).toContain("select-none");
    }
  });
  it("keeps old practitioners' appointments visible and limits booking cells to current practitioners", async () => {
    await render("day", [{ ...visit, practitionerId:"former", practitionerName:"Former practitioner" }]);
    expect(buttons().some(b => b.title.includes("Former practitioner"))).toBe(true);
    expect(buttons().some(b => b.getAttribute("aria-label")?.startsWith("Find an opening with Former"))).toBe(false);
  });
  it("offers a cell at each of the server's candidate starts for the default service, and nowhere else", async () => {
    // Chloe's day opens at 9:30 (so her starts are 9:30, 10:30, ...), and 11:45 is the start next to another booking; Maya keeps the hourly set.
    serveOpenings({ chloe: ["09:30", "10:30", "11:45", "12:30"] });
    await render("day", []);
    expect(findOpenings).toHaveBeenCalledExactlyOnceWith({
      studioId: "studio", serviceId: "svc0", practitionerIds: [maya.id, chloe.id], fromDate: date, toDate: date, earliest: "00:00", latestEnd: null,
    });
    const offered = (who: string) => labels(`button[data-desk-slot]`).filter(l => l?.includes(`with ${who} `)).map(l => l!.split(" from ")[1]);
    expect(offered("Chloe")).toEqual(["9:30 AM", "10:30 AM", "11:45 AM", "12:30 PM"]);
    // Every offered cell's start is a member of what the server returned for that practitioner and day.
    const returned = new Set((await findOpenings.mock.results[0].value as { openings: { practitionerId: string; localTime: string }[] }).openings
      .map(o => `${o.practitionerId} ${o.localTime}`));
    for (const cell of el.querySelectorAll<HTMLButtonElement>("button[data-desk-slot]")) {
      const who = cell.getAttribute("aria-label")!.includes("with Maya ") ? maya.id : chloe.id;
      expect(returned.has(`${who} ${String(Math.floor(Number(cell.dataset.deskStart) / 60)).padStart(2, "0")}:${String(Number(cell.dataset.deskStart) % 60).padStart(2, "0")}`)).toBe(true);
    }
    // A cell books its own start.
    act(() => el.querySelector<HTMLButtonElement>(`button[data-desk-slot][aria-label="Find an opening with Chloe on ${date} from 9:30 AM"]`)!.click());
    expect(el.querySelector('section[aria-label="Desk booking"]')?.textContent).toContain(`Chloe · ${date} · 09:30`);
  });
  it("still offers no start that has passed, and reads nothing for a day already over", async () => {
    // 14:20Z is 10:20 in Toronto: 9 AM and 10 AM have started, so 11 AM is the first cell.
    await render("day", [], { nowIso: date + "T14:20:00Z" });
    const maya = labels("button[data-desk-slot]").filter(l => l?.includes("Maya"));
    expect(maya[0]).toBe(`Find an opening with Maya on ${date} from 11:00 AM`);
    findOpenings.mockClear();
    await render("day", [], { date: "2099-06-14", nowIso: date + "T14:20:00Z" });
    expect(labels("button[data-desk-slot]")).toEqual([]);
    expect(findOpenings).not.toHaveBeenCalled();
    await render("day", [], { date: "2099-06-16", nowIso: date + "T14:20:00Z" });
    expect(labels("button[data-desk-slot]")[0]).toBe("Find an opening with Maya on 2099-06-16 from 9:00 AM");
  });
  it("reads once per view, not on every render, and drops an answer for a view it has left", async () => {
    let answerFirst: (value: Awaited<ReturnType<typeof findDeskOpeningsAction>>) => void = () => {};
    findOpenings.mockImplementationOnce(() => new Promise(resolve => { answerFirst = resolve; }));
    await render("day", []);
    expect(el.querySelector('[role="status"]')?.textContent).toBe("Loading bookable times…");
    expect(el.querySelector('[aria-label="Appointment time grid"]')?.getAttribute("aria-busy")).toBe("true");
    expect(labels("button[data-desk-slot]")).toEqual([]);
    await render("day", [], { date: "2099-06-16" }); // the receptionist moves to the next day before the first answer
    expect(findOpenings).toHaveBeenCalledTimes(2);
    await act(async () => answerFirst({ ok: true, openings: [{ date, localTime: "15:15", start: "", end: "", practitionerId: chloe.id, practitionerName: "", serviceId: "svc0" }] }));
    expect(labels("button[data-desk-slot]").some(l => l?.includes("3:15 PM"))).toBe(false);
    expect(labels("button[data-desk-slot]")[0]).toBe("Find an opening with Maya on 2099-06-16 from 9:00 AM");
    await render("day", [], { date: "2099-06-16" }); // the same view again: no second read
    expect(findOpenings).toHaveBeenCalledTimes(2);
  });
  it("points to Find time when the times cannot be read or come back cut short", async () => {
    findOpenings.mockResolvedValueOnce({ ok: false, error: "Could not load available times. Try again." });
    await render("day", []);
    expect(el.querySelector('[role="status"]')?.textContent).toBe("Bookable times could not be shown here. Use Find time.");
    expect(labels("button[data-desk-slot]")).toEqual([]);
    serveOpenings({}, { limited: true });
    await render("day", [], { date: "2099-06-16" });
    expect(el.querySelector('[role="status"]')?.textContent).toBe("Some bookable times are not shown here. Use Find time to see them all.");
  });
  it("gives an hour-long slot a 60px cell, marked + Book on a touch screen, and skips a start that is taken", async () => {
    await render("day", [visit, adjacent], { booking: { ...booking, services: [{ id: "svc", name: "Electrolysis", durationMinutes: 15 }] } });
    // Maya is busy from 10:00, so her 10 AM start offers no cell; Chloe's does.
    expect(labels("button[data-desk-slot]")).not.toContain(`Find an opening with Maya on ${date} from 10:00 AM`);
    const cell = el.querySelector<HTMLButtonElement>(`button[data-desk-slot][aria-label="Find an opening with Chloe on ${date} from 10:00 AM"]`)!;
    expect(cell.style.height).toBe("60px");
    expect(cell.textContent).toBe("+ Book");
    expect(cell.querySelector("span")!.className).toContain("pointer-coarse:inline-block");
    act(() => cell.click());
    expect(el.querySelector('section[aria-label="Desk booking"] h2')?.textContent).toBe("Book appointment");
    expect(el.querySelector('section[aria-label="Desk booking"]')?.textContent).toContain(`Chloe · ${date} · 10:00`);
  });
  it("gives starts 15 minutes apart each their own band, with no overlap, and each books its own start", async () => {
    serveOpenings({ chloe: ["09:00", "09:15", "11:45", "12:00", "16:45"] });
    await render("day", [{ ...visit, practitionerId: chloe.id, practitionerName: chloe.name, startsAt: date + "T16:30:00Z", endsAt: date + "T16:45:00Z" }]);
    const cells = [...el.querySelectorAll<HTMLButtonElement>(`button[data-desk-slot][aria-label^="Find an opening with Chloe"]`)];
    const bands = cells.map(c => ({ start: Number(c.dataset.deskStart), top: parseFloat(c.style.top), bottom: parseFloat(c.style.top) + parseFloat(c.style.height) }));
    expect(bands.map(b => b.start)).toEqual([540, 555, 705, 720, 1005]);
    // Each band ends where the next start begins (9:00 at 9:15, 11:45 at 12:00), or at the appointment card that starts first (12:00 at 12:30).
    expect(bands.map(b => b.bottom - b.top)).toEqual([15, 60, 15, 30, 60]);
    for (let i = 1; i < bands.length; i += 1) expect(bands[i - 1].bottom, `band ${i - 1} stops before band ${i}`).toBeLessThanOrEqual(bands[i].top);
    // A band too short for the words still shows a visible "+".
    expect(cells[0].textContent).toBe("+");
    expect(cells[1].textContent).toBe("+ Book");
    for (const [index, time] of [[0, "09:00"], [1, "09:15"]] as const) {
      act(() => cells[index].click());
      expect(el.querySelector('section[aria-label="Desk booking"]')?.textContent).toContain(`Chloe · ${date} · ${time}`);
    }
  });
  describe("drag to book", () => {
    // jsdom has no layout: every rectangle is at 0, so a clientY is its minute offset from the grid's first hour (HOUR_START, 6 AM).
    const at = (hour: number, minute = 0) => (hour - HOUR_START) * 60 + minute;
    const pointer = (target: Element, type: string, init: { y: number; x?: number; pointerType: string; pointerId?: number }) => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: init.x ?? 5, clientY: init.y, button: 0 });
      Object.defineProperties(event, { pointerType: { value: init.pointerType }, pointerId: { value: init.pointerId ?? 1 } });
      act(() => { target.dispatchEvent(event); });
    };
    // Plain touch events, as iOS Safari sends them (the desk's touch path listens to these, not to pointer events).
    const touch = (target: Element, type: "touchstart" | "touchmove" | "touchend" | "touchcancel", y: number) => {
      const point = { clientX: 5, clientY: y, identifier: 1, target };
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperties(event, {
        touches: { value: type === "touchend" || type === "touchcancel" ? [] : [point] },
        changedTouches: { value: [point] },
      });
      act(() => { target.dispatchEvent(event); });
      return event;
    };
    const withService = { ...booking, services: [{ id: "short", name: "Short", durationMinutes: 15 }, { id: "svc", name: "Long visit", durationMinutes: 45 }] };
    const chloeAt = (time: string) => el.querySelector(`button[data-desk-slot][aria-label="Find an opening with Chloe on ${date} from ${time}"]`)!;
    const panelText = () => el.querySelector('section[aria-label="Desk booking"]')?.textContent ?? "";
    const selected = () => el.querySelector("[data-slot-selection]");
    beforeEach(() => {
      Element.prototype.setPointerCapture = vi.fn();
      Element.prototype.releasePointerCapture = vi.fn();
    });
    afterEach(() => { vi.useRealTimers(); });

    it("books the dragged range with a mouse, choosing the service of that length", async () => {
      await render("day", [], { booking: withService });
      const cell = chloeAt("1:00 PM");
      pointer(cell, "pointerdown", { y: at(13), pointerType: "mouse" });
      pointer(cell, "pointermove", { y: at(13, 30), pointerType: "mouse" });
      expect(selected()?.textContent, "the dragged range is drawn").toBe("1:00 PM to 1:45 PM · 45 min");
      pointer(cell, "pointerup", { y: at(13, 30), pointerType: "mouse" });
      expect(panelText()).toContain(`Chloe · ${date} · 13:00`);
      expect(el.querySelector<HTMLSelectElement>('section[aria-label="Desk booking"] select')?.value).toBe("svc");
    });

    it("books the dragged range with a finger after a long press, from the server start at or before the press", async () => {
      vi.useFakeTimers();
      await render("day", [], { booking: withService });
      // Press the 1 PM cell at 1:15, hold, drag to 1:30: the range runs from the 1 PM start to 1:45, so the 45-minute service is chosen.
      const cell = chloeAt("1:00 PM");
      touch(cell, "touchstart", at(13, 15));
      act(() => { vi.advanceTimersByTime(TOUCH_HOLD_MS - 1); });
      expect(selected(), "no drag before the hold completes").toBeNull();
      act(() => { vi.advanceTimersByTime(1); });
      expect(selected()?.textContent, "the hold starts a drag on the cell's own start").toBe("1:00 PM to 1:15 PM · 15 min");
      expect(touch(cell, "touchmove", at(13, 30)).defaultPrevented, "the drag, not the page, takes the finger").toBe(true);
      expect(selected()?.textContent).toBe("1:00 PM to 1:45 PM · 45 min");
      expect(touch(cell, "touchend", at(13, 30)).defaultPrevented, "no compatibility click after the drag").toBe(true);
      act(() => (cell as HTMLButtonElement).click()); // a browser that clicks anyway must not book a second time
      expect(panelText()).toContain(`Chloe · ${date} · 13:00`);
      expect(el.querySelector<HTMLSelectElement>('section[aria-label="Desk booking"] select')?.value).toBe("svc");
      // A quick tap later is still a tap: the hold never completes, and the cell's own click books that hour with the default service.
      act(() => { vi.advanceTimersByTime(1000); });
      const three = chloeAt("3:00 PM");
      touch(three, "touchstart", at(15));
      touch(three, "touchend", at(15));
      act(() => (three as HTMLButtonElement).click());
      expect(panelText()).toContain(`Chloe · ${date} · 15:00`);
      expect(el.querySelector<HTMLSelectElement>('section[aria-label="Desk booking"] select')?.value).toBe("short");
    });

    it("books the pressed start when a held finger lifts without moving", async () => {
      vi.useFakeTimers();
      await render("day", [], { booking: withService });
      const cell = chloeAt("1:00 PM");
      touch(cell, "touchstart", at(13, 20));
      act(() => { vi.advanceTimersByTime(TOUCH_HOLD_MS); });
      touch(cell, "touchend", at(13, 20));
      act(() => (cell as HTMLButtonElement).click());
      expect(panelText()).toContain(`Chloe · ${date} · 13:00`);
      expect(el.querySelector<HTMLSelectElement>('section[aria-label="Desk booking"] select')?.value).toBe("short");
    });

    it("lets a finger that moves before the hold scroll the grid, and books nothing", async () => {
      vi.useFakeTimers();
      await render("day", [], { booking: withService });
      const cell = chloeAt("1:00 PM");
      touch(cell, "touchstart", at(13));
      expect(touch(cell, "touchmove", at(13) + TOUCH_SLOP_PX + 5).defaultPrevented, "the grid keeps its scroll").toBe(false);
      act(() => { vi.advanceTimersByTime(TOUCH_HOLD_MS * 2); });
      expect(touch(cell, "touchmove", at(14)).defaultPrevented).toBe(false);
      expect(selected()).toBeNull();
      touch(cell, "touchend", at(14));
      expect(el.querySelector('section[aria-label="Desk booking"]')).toBeNull();
    });

    it("takes the touch scroll only while a held drag is in progress, and never from a press on an appointment", async () => {
      vi.useFakeTimers();
      await render("day", [{ ...visit, practitionerId: chloe.id, practitionerName: chloe.name }], { booking: withService });
      const cell = chloeAt("1:00 PM");
      touch(cell, "touchstart", at(13));
      act(() => { vi.advanceTimersByTime(TOUCH_HOLD_MS); });
      expect(touch(cell, "touchmove", at(13)).defaultPrevented).toBe(true);
      touch(cell, "touchend", at(13));
      act(() => { vi.advanceTimersByTime(1000); });
      expect(touch(cell, "touchmove", at(13)).defaultPrevented).toBe(false);
      const card = el.querySelector("[data-desk-card]")!;
      touch(card, "touchstart", at(10));
      act(() => { vi.advanceTimersByTime(TOUCH_HOLD_MS * 2); });
      expect(selected()).toBeNull();
      expect(touch(card, "touchmove", at(11)).defaultPrevented).toBe(false);
    });

    describe("one booking per press, whichever events the browser sends", () => {
      // jsdom has no PointerEvent; a browser's click IS one (Chromium and WebKit both), so give the click its real type and pointerType.
      class FakePointerEvent extends MouseEvent {
        pointerType: string;
        constructor(type: string, init: MouseEventInit & { pointerType?: string } = {}) { super(type, init); this.pointerType = init.pointerType ?? ""; }
      }
      const click = (target: Element, pointerType: string, detail = 1) => {
        act(() => { target.dispatchEvent(new FakePointerEvent("click", { bubbles: true, cancelable: true, detail, pointerType })); });
      };
      type OnBook = (date: string, person: string, time: string, duration?: number) => void;
      let onBook: ReturnType<typeof vi.fn<OnBook>>;
      let visits: DeskScheduleRow[] = [];
      const cell = () => el.querySelector(`button[data-desk-slot][aria-label="Find an opening with Chloe on ${date} from 1:00 PM"]`)!;
      beforeEach(() => {
        vi.stubGlobal("PointerEvent", FakePointerEvent);
        onBook = vi.fn<OnBook>();
        act(() => root.render(createElement(DeskTimeGrid, {
          today: date, nowIso: date + "T12:00:00Z", timezone: booking.timezone, bookableIds: [chloe.id], onVisit: vi.fn(), onBook,
          openings: { status: "ready", starts: { [`${date}|${chloe.id}`]: [540, 600, 660, 720, 780, 840] } },
          columns: [{ date, person: { ...chloe, color: undefined }, heading: "Chloe", visits }],
        })));
      });

      it("books a mouse click once: the press books it and the click that follows does not", async () => {
        pointer(cell(), "pointerdown", { y: at(13), pointerType: "mouse" });
        pointer(cell(), "pointerup", { y: at(13), pointerType: "mouse" });
        click(cell(), "mouse");
        expect(onBook.mock.calls).toEqual([[date, chloe.id, "13:00"]]);
      });

      it("books a WebKit tap, whose click says mouse although no mouse press started", async () => {
        // iPhone/iPad WebKit: touch pointerdown/up, then compatibility mouse events, then a click with pointerType "mouse" and detail 1.
        pointer(cell(), "pointerdown", { y: at(13), pointerType: "touch" });
        pointer(cell(), "pointerup", { y: at(13), pointerType: "touch" });
        click(cell(), "mouse");
        expect(onBook.mock.calls).toEqual([[date, chloe.id, "13:00"]]);
      });

      it("books a plain mouse click on the cell's own start, even below a booking later in that hour", async () => {
        // Chloe is busy 1:15-1:30 PM (17:15Z); a click on her 1 PM cell, released over 1:45, is a click on that cell, not an hour-long range.
        visits = [{ ...visit, practitionerId: chloe.id, practitionerName: chloe.name, startsAt: date + "T17:15:00Z", endsAt: date + "T17:30:00Z" }];
        act(() => root.render(createElement(DeskTimeGrid, {
          today: date, nowIso: date + "T12:00:00Z", timezone: booking.timezone, bookableIds: [chloe.id], onVisit: vi.fn(), onBook,
          openings: { status: "ready", starts: { [`${date}|${chloe.id}`]: [780] } }, columns: [{ date, person: { ...chloe, color: undefined }, heading: "Chloe", visits }],
        })));
        pointer(cell(), "pointerdown", { y: at(13, 45), pointerType: "mouse" });
        pointer(cell(), "pointerup", { y: at(13, 45), pointerType: "mouse" });
        click(cell(), "mouse");
        expect(onBook.mock.calls).toEqual([[date, chloe.id, "13:00"]]);
        visits = [];
      });

      it("books a keyboard press and a touch tap", async () => {
        click(cell(), "", 0);
        click(cell(), "touch");
        expect(onBook).toHaveBeenCalledTimes(2);
      });

      describe("server starts off the quarter hour (9:10, 10:10)", () => {
        // The press resolves to the server-start cell that CONTAINS it, at its exact start: a press at 10:12 is in the 10:10 cell (the quarter
        // before it, 10:00, would wrongly resolve to 9:10), and a press at 9:12 is in the 9:10 cell (its quarter, 9:00, has no start at all).
        const offQuarter = (rows: DeskScheduleRow[] = []) => act(() => root.render(createElement(DeskTimeGrid, {
          today: date, nowIso: date + "T12:00:00Z", timezone: booking.timezone, bookableIds: [chloe.id], onVisit: vi.fn(), onBook,
          openings: { status: "ready", starts: { [`${date}|${chloe.id}`]: [550, 610] } },
          columns: [{ date, person: { ...chloe, color: undefined }, heading: "Chloe", visits: rows }],
        })));
        const startCell = (time: string) => el.querySelector(`button[data-desk-slot][aria-label="Find an opening with Chloe on ${date} from ${time}"]`)!;

        it("a mouse click books the start of the cell it pressed", async () => {
          offQuarter();
          for (const [time, y] of [["10:10 AM", at(10, 12)], ["9:10 AM", at(9, 12)]] as const) {
            pointer(startCell(time), "pointerdown", { y, pointerType: "mouse" });
            pointer(startCell(time), "pointerup", { y, pointerType: "mouse" });
            click(startCell(time), "mouse");
          }
          expect(onBook.mock.calls).toEqual([[date, chloe.id, "10:10"], [date, chloe.id, "09:10"]]);
        });

        it("a mouse drag starts at the pressed cell's own start", async () => {
          offQuarter();
          pointer(startCell("10:10 AM"), "pointerdown", { y: at(10, 12), pointerType: "mouse" });
          pointer(startCell("10:10 AM"), "pointermove", { y: at(10, 40), pointerType: "mouse" });
          pointer(startCell("10:10 AM"), "pointerup", { y: at(10, 40), pointerType: "mouse" });
          expect(onBook.mock.calls).toEqual([[date, chloe.id, "10:10", 35]]);
        });

        it("a held finger lifted in place books the start of the cell it pressed", async () => {
          vi.useFakeTimers();
          offQuarter();
          for (const [time, y] of [["9:10 AM", at(9, 12)], ["10:10 AM", at(10, 12)]] as const) {
            touch(startCell(time), "touchstart", y);
            act(() => { vi.advanceTimersByTime(TOUCH_HOLD_MS); });
            touch(startCell(time), "touchend", y);
            act(() => { vi.advanceTimersByTime(1000); });
          }
          expect(onBook.mock.calls).toEqual([[date, chloe.id, "09:10"], [date, chloe.id, "10:10"]]);
        });
      });
    });

    describe("an appointment that starts before the grid's first hour", () => {
      const grid = (rows: DeskScheduleRow[]) => act(() => root.render(createElement(DeskTimeGrid, {
        today: date, nowIso: date + "T12:00:00Z", timezone: booking.timezone, bookableIds: [chloe.id], onVisit: vi.fn(), onBook: vi.fn(),
        openings: { status: "ready", starts: {} }, columns: [{ date, person: { ...chloe, color: undefined }, heading: "Chloe", visits: rows }],
      })));
      const card = (name: string) => buttons().find(b => b.title.includes(name));
      const early = { ...visit, practitionerId: chloe.id, practitionerName: chloe.name };

      it("is drawn clipped to the visible day, from its first visible minute to its end", () => {
        // 5:30-7:00 AM in Toronto: 6:00-7:00 is visible, so the card runs from the grid's top for that hour.
        grid([{ ...early, appointmentId: "dawn", clientName: "Dawn Visit", startsAt: date + "T09:30:00Z", endsAt: date + "T11:00:00Z" }]);
        const dawn = card("Dawn Visit");
        expect(dawn, "the visit is not dropped").toBeDefined();
        expect(dawn!.style.top).toBe("0px");
        expect(dawn!.querySelector<HTMLElement>("[data-desk-card-face]")!.style.height).toBe(`${60 - 2}px`);
    expect(dawn!.style.height, "the visible hour takes a press").toBe("60px");
      });

      it("draws an overnight visit's continuation into this day, clipped the same way", () => {
        // 10:00 PM the evening before to 7:00 AM this day.
        grid([{ ...early, appointmentId: "night", clientName: "Night Visit", startsAt: "2099-06-15T02:00:00Z", endsAt: date + "T11:00:00Z" }]);
        const night = card("Night Visit");
        expect(night, "the continuation is not dropped").toBeDefined();
        expect(night!.style.top).toBe("0px");
        expect(night!.querySelector<HTMLElement>("[data-desk-card-face]")!.style.height).toBe(`${60 - 2}px`);
    expect(night!.style.height, "the visible hour takes a press").toBe("60px");
      });

      it("still draws nothing for a visit wholly outside the visible day", () => {
        grid([{ ...early, appointmentId: "small-hours", clientName: "Small Hours", startsAt: date + "T07:00:00Z", endsAt: date + "T08:00:00Z" }]);
        expect(card("Small Hours")).toBeUndefined();
      });
    });

    it("refuses a drag that reaches into time already past", async () => {
      await render("day", [], { booking: withService, nowIso: date + "T15:20:00Z" }); // 11:20 in Toronto
      const cell = chloeAt("12:00 PM");
      pointer(cell, "pointerdown", { y: at(12), pointerType: "mouse" });
      pointer(cell, "pointerup", { y: at(10, 30), pointerType: "mouse" }); // up to 10:30, before now
      expect(el.querySelector('section[aria-label="Desk booking"]')).toBeNull();
    });
  });

  it("reads the starts again after a booking, so a start that booking created appears", async () => {
    // Before: Chloe's starts are on the hour. After booking 9:00-9:30 (zero buffer) the server also offers 9:30, right after it.
    let booked = false;
    findOpenings.mockImplementation(async input => ({ ok: true as const, openings: (booked ? ["09:30", "10:00"] : ["09:00", "10:00"]).map(t => ({
      date: input.fromDate, localTime: t, start: `${input.fromDate}T${t}:00Z`, end: `${input.fromDate}T${t}:00Z`,
      practitionerId: chloe.id, practitionerName: "Chloe", serviceId: input.serviceId })) }));
    vi.mocked(searchDeskBookingClientsAction).mockResolvedValue({ ok: true, clients: [{ id: "c1", displayName: "Name on file", contactHint: "•••1234" }] });
    vi.mocked(bookDeskOpeningAction).mockImplementation(async () => { booked = true; return { ok: true }; });
    await render("day", []);
    expect(labels("button[data-desk-slot]")).not.toContain(`Find an opening with Chloe on ${date} from 9:30 AM`);
    await act(async () => el.querySelector<HTMLButtonElement>(`button[data-desk-slot][aria-label="Find an opening with Chloe on ${date} from 9:00 AM"]`)!.click());
    const panel = () => el.querySelector('section[aria-label="Desk booking"]')!;
    const press = async (text: RegExp) => { await act(async () => [...panel().querySelectorAll("button")].find(b => text.test(b.textContent ?? ""))!.click()); };
    await press(/^Check selected time$/);
    const input = panel().querySelector<HTMLInputElement>("input")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "1234");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await press(/^Find client$/);
    await press(/^Name on file · •••1234$/);
    await press(/^Book appointment for/);
    expect(bookDeskOpeningAction).toHaveBeenCalledOnce();
    expect(labels("button[data-desk-slot]")).toContain(`Find an opening with Chloe on ${date} from 9:30 AM`);
  });
  it("reads the starts again when the schedule changes", async () => {
    await render("day", []);
    expect(findOpenings).toHaveBeenCalledTimes(1);
    await render("day", [{ ...visit, practitionerId: chloe.id, practitionerName: chloe.name }]);
    expect(findOpenings).toHaveBeenCalledTimes(2);
  });
  it("keeps an appointment above a booking cell that overlaps it, even while the cell is hovered or focused", async () => {
    // A 15-minute service and a 10:15-10:30 visit: Chloe's 10:00 cell runs 44-60px and covers the card's top.
    serveOpenings({ chloe: ["10:00"] });
    const short = { ...visit, appointmentId: "short", practitionerId: chloe.id, practitionerName: chloe.name, startsAt: date + "T14:15:00Z", endsAt: date + "T14:30:00Z" };
    await render("day", [short], { booking: { ...booking, services: [{ id: "svc", name: "Electrolysis", durationMinutes: 15 }] } });
    const cell = el.querySelector<HTMLButtonElement>(`button[data-desk-slot][aria-label="Find an opening with Chloe on ${date} from 10:00 AM"]`)!;
    contact.mockResolvedValue({ ok: true, phone: "•••0100", email: "•••@ex…com" });
    const card = buttons().find(b => b.getAttribute("aria-label")?.includes("Sam Rowan") && b.closest('[aria-label="Appointment time grid"]'))!;
    const z = (className: string, prefix = "") => Math.max(0, ...[...className.matchAll(new RegExp(`(?:^|\\s)${prefix}z-\\[?(\\d+)\\]?(?=\\s|$)`, "g"))].map(m => Number(m[1])));
    const cellTop = Math.max(z(cell.className), z(cell.className, "hover:"), z(cell.className, "focus-visible:"), z(cell.className, "focus:"));
    expect(z(card.className), "the card's resting stack order").toBeGreaterThan(cellTop);
    await act(async () => card.click());
    expect(el.querySelector('dialog[aria-labelledby="desk-visit-title"]')).not.toBeNull();
    expect(el.querySelector('section[aria-label="Desk booking"]')).toBeNull();
  });
  it("keeps the start right after a short visit tappable: the card's drawn minimum height never takes a tap from the next cell", async () => {
    // A day opening at 9:45: the server offers 10:30 and 10:45 right after a 10:15-10:30 visit. The owner grid draws that 15-minute card
    // 28px tall (to 10:43), but only its real 15 minutes may take a press; the 10:30 cell under the rest must stay the tap target.
    serveOpenings({ chloe: ["10:30", "10:45"] });
    const short = { ...visit, appointmentId: "short", practitionerId: chloe.id, practitionerName: chloe.name, startsAt: date + "T14:15:00Z", endsAt: date + "T14:30:00Z" };
    await render("day", [short], { booking: { ...booking, services: [{ id: "svc", name: "Electrolysis", durationMinutes: 15 }] } });
    const column = el.querySelector<HTMLElement>(`[data-desk-column][data-practitioner-id="${chloe.id}"]`)!;
    const card = column.querySelector<HTMLButtonElement>("button[data-desk-card]")!;
    const ten30 = column.querySelector<HTMLButtonElement>(`button[data-desk-slot][aria-label="Find an opening with Chloe on ${date} from 10:30 AM"]`)!;
    // jsdom has no hit testing, so model the browser's: the topmost (by z-index) target whose OWN box holds the point. A card's children must
    // never take a press themselves (a child drawn below the card's box would otherwise still catch it).
    for (const child of card.querySelectorAll("*")) expect(child.className, "a card child is never a press target").toContain("pointer-events-none");
    const z = (node: Element) => Math.max(0, ...[...node.className.matchAll(/(?:^|\s)z-\[?(\d+)\]?(?=\s|$)/g)].map(m => Number(m[1])));
    const hitAt = (y: number) => [...column.querySelectorAll<HTMLElement>("button[data-desk-slot], button[data-desk-card]")]
      .filter(node => parseFloat(node.style.top) <= y && y < parseFloat(node.style.top) + parseFloat(node.style.height))
      .sort((a, b) => z(b) - z(a))[0];
    expect(column.querySelector<HTMLElement>("[data-desk-card-face]")?.style.height, "the card is still drawn one row tall").toBe(`${ROW_HEIGHT_PX - 2}px`);
    const centre = (node: HTMLElement) => parseFloat(node.style.top) + parseFloat(node.style.height) / 2;
    expect(hitAt(centre(ten30)), "the 10:30 cell's centre").toBe(ten30);
    expect(hitAt(centre(card)), "the card's own time").toBe(card);
    act(() => ten30.click());
    expect(el.querySelector('section[aria-label="Desk booking"]')?.textContent).toContain(`Chloe · ${date} · 10:30`);
    contact.mockResolvedValue({ ok: true, phone: "•••0100", email: "•••@ex…com" });
    await act(async () => card.click());
    expect(el.querySelector('dialog[aria-labelledby="desk-visit-title"]')).not.toBeNull();
  });
  it("books 10:30 from a finger at the 10:30 cell's centre, under a short visit's drawn card: a quick tap and a held lift", () => {
    vi.useFakeTimers();
    try {
      type OnBook = (date: string, person: string, time: string, duration?: number) => void;
      const onBook = vi.fn<OnBook>();
      const short = { ...visit, appointmentId: "short", practitionerId: chloe.id, practitionerName: chloe.name, startsAt: date + "T14:15:00Z", endsAt: date + "T14:30:00Z" };
      act(() => root.render(createElement(DeskTimeGrid, {
        today: date, nowIso: date + "T12:00:00Z", timezone: booking.timezone, bookableIds: [chloe.id], onVisit: vi.fn(), onBook,
        openings: { status: "ready", starts: { [`${date}|${chloe.id}`]: [585, 630, 645] } }, // 9:45, 10:30, 10:45
        columns: [{ date, person: { ...chloe, color: undefined }, heading: "Chloe", visits: [short] }],
      })));
      const ten30 = el.querySelector<HTMLButtonElement>(`button[data-desk-slot][data-desk-start="630"]`)!;
      const y = parseFloat(ten30.style.top) + parseFloat(ten30.style.height) / 2; // jsdom: the column's top is 0, so this is its clientY
      const finger = (type: string) => {
        const point = { clientX: 5, clientY: y, identifier: 1, target: ten30 };
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperties(event, { touches: { value: type === "touchend" ? [] : [point] }, changedTouches: { value: [point] } });
        act(() => { ten30.dispatchEvent(event); });
      };
      finger("touchstart"); finger("touchend"); act(() => ten30.click()); // a quick tap: the browser's click books it
      act(() => { vi.advanceTimersByTime(1000); });
      finger("touchstart"); act(() => { vi.advanceTimersByTime(TOUCH_HOLD_MS); }); finger("touchend"); act(() => ten30.click()); // a held lift
      expect(onBook.mock.calls).toEqual([[date, chloe.id, "10:30"], [date, chloe.id, "10:30"]]);
    } finally { vi.useRealTimers(); }
  });
  it("offers two practitioners the same start, and each cell books its own practitioner, when the server offers both", async () => {
    // A capacity-ON studio: the server offers 10:00 to both, even though Maya already has a visit from 10:00 in her own column.
    serveOpenings({ maya: ["10:00", "11:00"], chloe: ["10:00", "11:00"] });
    await render("day", [visit]);
    expect(labels("button[data-desk-slot]")).not.toContain(`Find an opening with Maya on ${date} from 10:00 AM`);
    const chloeTen = el.querySelector<HTMLButtonElement>(`button[data-desk-slot][aria-label="Find an opening with Chloe on ${date} from 10:00 AM"]`);
    expect(chloeTen, "Maya's 10:00 visit does not take Chloe's 10:00").not.toBeNull();
    act(() => chloeTen!.click());
    expect(el.querySelector('section[aria-label="Desk booking"]')?.textContent).toContain(`Chloe · ${date} · 10:00`);
    await render("day", []);
    for (const who of ["Maya", "Chloe"]) {
      act(() => el.querySelector<HTMLButtonElement>(`button[data-desk-slot][aria-label="Find an opening with ${who} on ${date} from 10:00 AM"]`)!.click());
      expect(el.querySelector('section[aria-label="Desk booking"]')?.textContent).toContain(`${who} · ${date} · 10:00`);
    }
  });
  it("offers no start the server withholds for a shared constraint, even with nothing in that practitioner's column", async () => {
    // A capacity-OFF studio is one resource: Maya's 10:00 visit makes the server withhold 10:00 from Chloe too.
    serveOpenings({ maya: ["11:00"], chloe: ["11:00"] });
    await render("day", [visit]);
    expect(labels("button[data-desk-slot]").filter(l => l?.includes("10:00 AM"))).toEqual([]);
    expect(labels("button[data-desk-slot]")).toContain(`Find an opening with Chloe on ${date} from 11:00 AM`);
  });
  it("colours each card by its own practitioner and draws no dot for a colour the desk was not given", async () => {
    await render("day", [visit, { ...adjacent, practitionerId: chloe.id, practitionerName: chloe.name, practitionerColor: "rose" }],
      { booking: { ...booking, practitioners: [{ ...maya, color: "teal" }, chloe, { id: "nova", name: "Nova" }] } });
    const cards = buttons().filter(b => b.title.includes("Short visit"));
    expect(cards.map(b => b.querySelector("[data-practitioner-color]")?.getAttribute("data-practitioner-color"))).toEqual(["teal", "rose"]);
    expect(cards.map(b => b.getAttribute("aria-label")?.split(" · ").at(-1))).toEqual(["Maya", "Chloe"]);
    const filter = (name: string) => Array.from(el.querySelectorAll("label")).find(l => l.textContent?.includes(name));
    expect(filter("Nova")?.querySelector("[data-practitioner-color]"), "unknown colour: no dot").toBeNull();
    expect(filter("Maya")?.querySelector("[data-practitioner-color]")?.getAttribute("data-practitioner-color")).toBe("teal");
  });
});
