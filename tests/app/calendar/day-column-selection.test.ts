// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DayColumn } from "@/app/(app)/calendar/DayColumn";
import { adoptStudioClock } from "@/lib/booking/studio-clock";
import { StudioClockProvider } from "@/components/studio-clock";
import { ROW_MINUTES, ROW_HEIGHT_PX } from "@/app/(app)/calendar/calendar-constants";
import type { QuickBookDrawer } from "@/app/(app)/calendar/QuickBookDrawer";
import type { QuickBlockDrawer } from "@/app/(app)/calendar/QuickBlockDrawer";

vi.mock("@/app/(app)/calendar/QuickBookDrawer", () => ({
  QuickBookDrawer: ({ open, draft, preferredPractitionerId }: ComponentProps<typeof QuickBookDrawer>) =>
    open && createElement("output", null, JSON.stringify({ ...draft, preferredPractitionerId })),
}));
vi.mock("@/app/(app)/calendar/QuickBlockDrawer", () => ({
  QuickBlockDrawer: ({ open, draft }: ComponentProps<typeof QuickBlockDrawer>) =>
    open && createElement("output", null, JSON.stringify(draft)),
}));
vi.mock("@/app/(app)/calendar/TimedBlockEditDrawer", () => ({ TimedBlockEditDrawer: () => null }));
vi.mock("@/app/(app)/calendar/AppointmentPreviewDrawer", () => ({ AppointmentPreviewDrawer: () => null }));

type Props = ComponentProps<typeof DayColumn>;
const date = "2030-03-04";
const teamColumn = { name: "Staff", practitionerId: "staff", allowCreate: true };
let host: HTMLDivElement;
let root: Root;

function render(props: Partial<Props> = {}) {
  act(() => root.render(createElement(DayColumn, {
    date, appts: [], timedBlocks: [], recurringBreaks: [], blocked: false, tz: "UTC", timeFormat: "12h",
    isOwner: true, practitionerCapacityEnabled: true, currentPractitionerId: "owner", currentPractitionerName: "Owner",
    clients: [], services: [], isToday: false, availability: null, closedDay: false, ...props,
  })));
}

const grid = () => host.querySelector<HTMLButtonElement>('button[aria-label^="Open quick-book draft"]')!;
const dialog = () => host.querySelector('[role="dialog"]');
const draft = () => JSON.parse(host.querySelector("output")?.textContent ?? "null");
function pointer(type: string, y: number, options: PointerEventInit = {}) {
  const event = new PointerEvent(type, { bubbles: true, pointerId: 7, pointerType: "mouse", clientY: y, ...options });
  act(() => { grid().dispatchEvent(event); });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ now: new Date("2030-03-04T10:59:59Z") });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("creating an appointment in a day column", () => {
  it("repositions an existing appointment on a provider-only clock revision", () => {
    const tz = "Etc/GMT-4";
    const visit = {
      id: "visit", status: "confirmed", starts_at: "2030-03-04T10:00:00Z",
      ends_at: "2030-03-04T11:00:00Z", duration_minutes: 60, client: { id: "client", name: "Sample" },
    } as Props["appts"][number];
    const child = createElement(DayColumn, {
      date, appts: [visit], timedBlocks: [], recurringBreaks: [], blocked: false, tz, timeFormat: "12h",
      isOwner: true, practitionerCapacityEnabled: true, currentPractitionerId: "owner", currentPractitionerName: "Owner",
      clients: [], services: [], isToday: false, availability: null, closedDay: false,
    });
    const show = (minutes: number) => {
      const provider: ComponentProps<typeof StudioClockProvider> = {
        clock: { timeZone: tz, until: Date.UTC(2031, 0), offsets: [[Date.UTC(2030, 0), minutes]] }, children: child,
      };
      act(() => root.render(createElement(StudioClockProvider, provider)));
    };
    const top = () => Number.parseFloat([...host.querySelectorAll("button")].find(b => b.textContent?.includes("Sample"))!.style.top);
    show(60);
    const previous = top();
    expect(previous).toBe((11 - 6) * 60 * ROW_HEIGHT_PX / ROW_MINUTES);
    show(120);
    expect(top() - previous).toBe(60 * ROW_HEIGHT_PX / ROW_MINUTES);
    pointer("pointerdown", 30);
    adoptStudioClock({ timeZone: tz, until: Date.UTC(2031, 0), offsets: [[Date.UTC(2030, 0), 180]] });
    pointer("pointermove", 61);
    expect(top() - previous).toBe(120 * ROW_HEIGHT_PX / ROW_MINUTES);
    expect(host.textContent).toContain("6:30 AM to 7:15 AM · 45 min");
  });

  it("moves the range without rereading visits and updates a card when its end time passes", () => {
    const start = vi.fn(() => "2030-03-04T10:00:00Z");
    const visit = {
      id: "visit", status: "confirmed", get starts_at() { return start(); },
      ends_at: "2030-03-04T11:00:00Z", duration_minutes: 60, client: { id: "client", name: "Sample" },
    } as Props["appts"][number];
    render({ appts: [visit] });
    expect(start).toHaveBeenCalled();
    expect(host.textContent).toContain("Sample");
    expect(host.textContent).not.toContain("Done");
    start.mockClear();
    pointer("pointerdown", 30);
    pointer("pointermove", 44);
    expect(host.textContent).toContain("6:30 AM to 6:45 AM · 15 min");
    pointer("pointermove", 61);
    expect(host.textContent).toContain("6:30 AM to 7:15 AM · 45 min");
    expect(start).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1000);
    pointer("pointermove", 77);
    expect(host.textContent).toContain("Done");
    expect(host.textContent).toContain("6:30 AM to 7:30 AM · 60 min");
    render({ appts: [{ ...visit, status: "no_show" }], timeFormat: "24h" });
    expect(host.textContent).toContain("No-show");
    expect(host.textContent).toContain("06:30 to 07:30 · 60 min");
    pointer("pointerup", 91);
    expect(dialog()?.textContent).toContain("06:30 to 07:45");
    act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    expect(dialog()).toBeNull();
    expect(draft()).toBeNull();
  });

  it("refreshes an ended card when the clock moves back and keeps the drag through a visit update", () => {
    const visit = {
      id: "visit", status: "confirmed", starts_at: "2030-03-04T09:00:00Z",
      ends_at: "2030-03-04T10:00:00Z", duration_minutes: 60, client: { id: "client", name: "Sample" },
    } as Props["appts"][number];
    render({ teamColumn, appts: [visit] });
    const button = grid();
    button.setPointerCapture = vi.fn();
    button.releasePointerCapture = vi.fn();
    pointer("pointerdown", 32);
    pointer("pointermove", 58);
    expect(button.setPointerCapture).toHaveBeenCalledWith(7);
    expect(host.textContent).toContain("Done");

    vi.setSystemTime(new Date("2030-03-04T09:59:59Z"));
    pointer("pointermove", 77);
    expect(host.textContent).toContain("Sample");
    expect(host.textContent).not.toContain("Done");
    expect(host.textContent).toContain("6:30 AM to 7:30 AM · 60 min");

    render({ teamColumn, appts: [{ ...visit, status: "no_show" }] });
    expect(host.textContent).toContain("No-show");
    expect(host.textContent).toContain("6:30 AM to 7:30 AM · 60 min");
    expect(draft()).toBeNull();
    pointer("pointerup", 91);
    expect(button.releasePointerCapture).toHaveBeenCalledWith(7);
    expect(draft()).toEqual({ localDate: date, localTime: "06:30", durationMinutes: 75, preferredPractitionerId: "staff" });
  });

  it.each(["Book appointment", "Block time"])("captures a reverse drag and sends the released range to %s", action => {
    render();
    const button = grid();
    button.getBoundingClientRect = () => new DOMRect(0, 100, 200, 1020);
    button.setPointerCapture = vi.fn();
    button.releasePointerCapture = vi.fn();
    pointer("pointerdown", 198);
    expect(button.setPointerCapture).toHaveBeenCalledWith(7);
    pointer("pointermove", 162);
    pointer("pointerup", 120, { pointerId: 8 });
    expect(host.textContent).toContain("7:00 AM to 7:45 AM · 45 min");
    expect(dialog()).toBeNull();
    pointer("pointerup", 146);
    expect(button.releasePointerCapture).toHaveBeenCalledWith(7);
    expect(dialog()?.textContent).toContain("6:45 AM to 7:45 AM");
    act(() => { [...dialog()!.querySelectorAll("button")].find(b => b.textContent === action)!.click(); });
    expect(draft()).toEqual(action === "Book appointment"
      ? { localDate: date, localTime: "06:45", durationMinutes: 60 }
      : { localDate: date, startLocal: "06:45", endLocal: "07:45" });
  });

  it("ignores touch and non-primary buttons, and treats a two-pixel move as a tap", () => {
    render();
    pointer("pointerdown", 29, { pointerType: "touch" });
    pointer("pointerup", 61, { pointerType: "touch" });
    pointer("pointerdown", 29, { button: 2 });
    pointer("pointerup", 61, { button: 2 });
    expect(dialog()).toBeNull();
    expect(draft()).toBeNull();
    pointer("pointerdown", 29);
    pointer("pointerup", 31);
    expect(draft()).toEqual({ localDate: date, localTime: "06:15" });
  });

  it.each(["Enter", " "])("opens the first slot with %j", key => {
    render();
    act(() => { grid().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })); });
    expect(draft()).toEqual({ localDate: date, localTime: "06:00" });
  });

  it("drops cancelled selections and never carries an active drag to a different date", () => {
    render({ teamColumn });
    pointer("pointerdown", 30);
    pointer("pointermove", 60);
    pointer("pointercancel", 60);
    pointer("pointerup", 60);
    expect(host.textContent).not.toContain("30 min");
    expect(draft()).toBeNull();
    pointer("pointerdown", 30);
    pointer("pointermove", 60);
    expect(host.textContent).toContain("30 min");
    render({ teamColumn, date: "2030-03-05" });
    pointer("pointerup", 60);
    expect(host.textContent).not.toContain("30 min");
    expect(draft()).toBeNull();
  });

  it("discards a captured drag when creation is revoked, even if permission returns before release", () => {
    render({ teamColumn });
    const button = grid();
    button.setPointerCapture = vi.fn();
    pointer("pointerdown", 30);
    pointer("pointermove", 60);
    expect(button.setPointerCapture).toHaveBeenCalledWith(7);
    expect(host.textContent).toContain("6:30 AM to 7:00 AM · 30 min");

    render({ teamColumn: { ...teamColumn, allowCreate: false } });
    expect(host.querySelector("button")).toBeNull();
    expect(host.textContent).not.toContain("30 min");
    expect(draft()).toBeNull();
    render({ teamColumn });
    expect(host.textContent).not.toContain("30 min");
    pointer("pointerup", 75);
    expect(dialog()).toBeNull();
    expect(draft()).toBeNull();

    pointer("pointerdown", 95);
    pointer("pointerup", 120);
    expect(draft()).toEqual({ localDate: date, localTime: "07:30", durationMinutes: 30, preferredPractitionerId: "staff" });
  });

  it("only offers creation in allowed team columns and books directly with that practitioner", () => {
    render({ teamColumn: { ...teamColumn, allowCreate: false } });
    expect(host.querySelector("button")).toBeNull();
    render({ teamColumn });
    pointer("pointerdown", 45);
    pointer("pointerup", 80);
    expect(dialog()).toBeNull();
    expect(draft()).toEqual({ localDate: date, localTime: "06:45", durationMinutes: 45, preferredPractitionerId: "staff" });
  });
});
