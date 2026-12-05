// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeskCalendar } from "@/app/(desk)/desk/DeskCalendar";
import { DeskTimeGrid, TOUCH_HOLD_MS, TOUCH_SLOP_PX } from "@/app/(desk)/desk/DeskTimeGrid";
import { findDeskOpeningsAction } from "@/app/(desk)/desk/booking-actions";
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
  it("renders adjacent quarter-hour appointments at their occupied height, both using the full column", async () => {
    await render("day");
    const cards = buttons().filter(b => b.title.includes("Short visit"));
    expect(cards.map(b => b.style.height)).toEqual(["15px","15px"]);
    expect(cards[0].style.width).toBe(cards[1].style.width);
    expect(cards[0].style.width).toContain("100%");
    expect(parseInt(cards[1].style.top) - parseInt(cards[0].style.top)).toBe(15);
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
  it("gives each start a cell of at least 44px, marked + Book on a touch screen, and skips a start that is taken", async () => {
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
    serveOpenings({ chloe: ["13:00", "13:15"] });
    await render("day", [], { date: "2099-06-16" });
    // Starts 15 minutes apart still get the 44px floor each (the later one sits above the earlier one's lower part).
    expect(el.querySelector<HTMLButtonElement>('button[data-desk-slot][aria-label="Find an opening with Chloe on 2099-06-16 from 1:00 PM"]')!.style.height).toBe("44px");
  });
  describe("drag to book", () => {
    // jsdom has no layout: every rectangle is at 0, so a pointer's clientY is its minute offset from the grid's first hour (9 AM).
    const pointer = (target: Element, type: string, init: { y: number; x?: number; pointerType: string; pointerId?: number }) => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: init.x ?? 5, clientY: init.y, button: 0 });
      Object.defineProperties(event, { pointerType: { value: init.pointerType }, pointerId: { value: init.pointerId ?? 1 } });
      act(() => { target.dispatchEvent(event); });
    };
    const withService = { ...booking, services: [{ id: "short", name: "Short", durationMinutes: 15 }, { id: "svc", name: "Long visit", durationMinutes: 45 }] };
    const chloeCell = () => el.querySelector(`button[data-desk-slot][aria-label^="Find an opening with Chloe"]`)!;
    const chloeAt = (time: string) => el.querySelector(`button[data-desk-slot][aria-label="Find an opening with Chloe on ${date} from ${time}"]`)!;
    const panelText = () => el.querySelector('section[aria-label="Desk booking"]')?.textContent ?? "";
    beforeEach(() => {
      Element.prototype.setPointerCapture = vi.fn();
      Element.prototype.releasePointerCapture = vi.fn();
    });
    afterEach(() => { vi.useRealTimers(); });

    it("books the dragged range with a mouse, choosing the service of that length", async () => {
      await render("day", [], { booking: withService });
      const cell = el.querySelector(`button[data-desk-slot][aria-label="Find an opening with Chloe on ${date} from 1:00 PM"]`)!;
      pointer(cell, "pointerdown", { y: 240, pointerType: "mouse" });
      pointer(cell, "pointermove", { y: 270, pointerType: "mouse" });
      expect(el.querySelector(".bg-sky-200\\/70"), "the dragged range is drawn").not.toBeNull();
      pointer(cell, "pointerup", { y: 270, pointerType: "mouse" });
      expect(panelText()).toContain(`Chloe · ${date} · 13:00`);
      expect(el.querySelector<HTMLSelectElement>('section[aria-label="Desk booking"] select')?.value).toBe("svc");
    });

    it("books the dragged range with a finger after a long press, and keeps a quick tap a tap", async () => {
      vi.useFakeTimers();
      await render("day", [], { booking: withService });
      // Press the 1 PM cell at 1:15, hold, drag to 1:30: the range runs 1:00-1:45, 45 minutes, so the 45-minute service is chosen (a tap keeps "Short").
      pointer(chloeAt("1:00 PM"), "pointerdown", { y: 255, pointerType: "touch" });
      act(() => { vi.advanceTimersByTime(TOUCH_HOLD_MS - 1); });
      expect(el.querySelector(".bg-sky-200\\/70"), "no drag before the hold completes").toBeNull();
      act(() => { vi.advanceTimersByTime(1); });
      expect(el.querySelector(".bg-sky-200\\/70"), "the hold starts a drag").not.toBeNull();
      // Taking capture from the pressed cell fires the cell's lostpointercapture, which bubbles to the column: that handoff must not end the drag.
      pointer(chloeAt("1:00 PM"), "lostpointercapture", { y: 255, pointerType: "touch" });
      expect(el.querySelector(".bg-sky-200\\/70"), "the drag survives the capture handoff").not.toBeNull();
      pointer(chloeAt("1:00 PM"), "pointermove", { y: 270, pointerType: "touch" });
      pointer(chloeAt("1:00 PM"), "pointerup", { y: 270, pointerType: "touch" });
      act(() => (chloeAt("1:00 PM") as HTMLButtonElement).click()); // the browser's click after the lift must not book a second time
      expect(panelText()).toContain(`Chloe · ${date} · 13:00`);
      expect(el.querySelector<HTMLSelectElement>('section[aria-label="Desk booking"] select')?.value).toBe("svc");
      // A quick tap later is still a tap: it books that hour with the default service.
      act(() => { vi.advanceTimersByTime(1000); });
      act(() => (el.querySelector(`button[data-desk-slot][aria-label="Find an opening with Chloe on ${date} from 3:00 PM"]`) as HTMLButtonElement).click());
      expect(panelText()).toContain(`Chloe · ${date} · 15:00`);
      expect(el.querySelector<HTMLSelectElement>('section[aria-label="Desk booking"] select')?.value).toBe("short");
    });

    it("lets a finger that moves before the hold scroll the page, and books nothing", async () => {
      vi.useFakeTimers();
      await render("day", [], { booking: withService });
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

    it("takes the page's touch scroll only while a held drag is in progress", async () => {
      vi.useFakeTimers();
      await render("day", [], { booking: withService });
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
        pointer(cell(), "pointerdown", { y: 240, pointerType: "mouse" });
        pointer(cell(), "pointerup", { y: 240, pointerType: "mouse" });
        click(cell(), "mouse");
        expect(onBook.mock.calls).toEqual([[date, chloe.id, "13:00"]]);
      });

      it("books a WebKit tap, whose click says mouse although no mouse press started", async () => {
        // iPhone/iPad WebKit: touch pointerdown/up, then compatibility mouse events, then a click with pointerType "mouse" and detail 1.
        pointer(cell(), "pointerdown", { y: 240, pointerType: "touch" });
        pointer(cell(), "pointerup", { y: 240, pointerType: "touch" });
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
        pointer(cell(), "pointerdown", { y: 285, pointerType: "mouse" });
        pointer(cell(), "pointerup", { y: 285, pointerType: "mouse" });
        click(cell(), "mouse");
        expect(onBook.mock.calls).toEqual([[date, chloe.id, "13:00"]]);
        visits = [];
      });

      it("books a keyboard press and a touch tap", async () => {
        click(cell(), "", 0);
        click(cell(), "touch");
        expect(onBook).toHaveBeenCalledTimes(2);
      });
    });

    it("refuses a drag that reaches into time already past", async () => {
      await render("day", [], { booking: withService, nowIso: date + "T15:20:00Z" }); // 11:20 in Toronto
      const cell = el.querySelector(`button[data-desk-slot][aria-label="Find an opening with Chloe on ${date} from 12:00 PM"]`)!;
      pointer(cell, "pointerdown", { y: 180, pointerType: "mouse" });
      pointer(cell, "pointerup", { y: 90, pointerType: "mouse" }); // up to 10:30, before now
      expect(el.querySelector('section[aria-label="Desk booking"]')).toBeNull();
    });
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
