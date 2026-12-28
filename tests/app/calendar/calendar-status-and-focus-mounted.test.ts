// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {}, replace() {} }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/calendar" }));
const { createElement: h } = await import("react");
vi.mock("@/app/(app)/calendar/QuickBookDrawer", () => ({ QuickBookDrawer: () => null }));
vi.mock("@/app/(app)/calendar/QuickBlockDrawer", () => ({ QuickBlockDrawer: () => null }));
vi.mock("@/app/(app)/calendar/TimedBlockEditDrawer", () => ({ TimedBlockEditDrawer: () => null }));
vi.mock("@/app/(app)/calendar/AppointmentPreviewDrawer", () => ({
  AppointmentPreviewDrawer: ({ appointment, onClose }: { appointment: { id: string } | null; onClose: () => void }) =>
    appointment ? h("div", { role: "dialog", "aria-modal": "true", "aria-label": "Appointment preview" }, h("button", { onClick: onClose }, "Close preview")) : null,
}));
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { DayColumn } = await import("@/app/(app)/calendar/DayColumn");
const { NowLine, NowTime } = await import("@/app/(app)/calendar/NowLine");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const visit = (id: string, status: string, time: string, client = "Avery Sample") => ({
  id, status, starts_at: `2026-11-17T${time}:00.000Z`, ends_at: `2026-11-17T${time.slice(0, 2)}:59:00.000Z`, duration_minutes: 59,
  client: { name: client }, service: { id: "s", name: "Electrolysis", calendar_color: "teal" }, practitioner: null, practitioner_id: null,
});
const column = (appts: unknown[]) => h(DayColumn as never, {
  date: "2026-11-17", appts, timedBlocks: [], recurringBreaks: [], blocked: false, tz: "UTC", timeFormat: "12h", isOwner: true,
  practitionerCapacityEnabled: false, currentPractitionerId: "p", currentPractitionerName: "Robin", clients: [], services: [],
  isToday: false, availability: null, closedDay: false,
} as never);
let host: HTMLElement;
let root: ReturnType<typeof createRoot>;
const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").includes(name) && !b.closest("[inert]"))!;
const click = (el: HTMLElement) => act(() => { el.focus(); el.click(); });

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-11-17T14:30:00.000Z") });
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("pointer: fine"), addEventListener() {}, removeEventListener() {} }));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a finished visit is told apart by a mark and a word, not only by colour", () => {
  it.each([
    ["completed", "Completed", "completed"],
    ["confirmed", "Done", "done"],
    ["no_show", "No-show", "no_show"],
  ])("%s shows the word %s beside its own mark", (status, word, mark) => {
    act(() => root.render(column([visit("a", status, "10:00")])));
    const card = button(word);
    expect(card.textContent).toContain(word);
    expect(card.querySelectorAll("[data-status-mark]")).toHaveLength(1);
    expect(card.querySelector("[data-status-mark]")!.getAttribute("data-status-mark")).toBe(mark);
    expect(card.querySelector("[data-status-mark]")!.getAttribute("aria-hidden")).toBe("true");
  });
  it("an upcoming visit carries no mark", () => {
    act(() => root.render(column([visit("a", "confirmed", "16:00")])));
    expect(host.querySelector("[data-status-mark]")).toBeNull();
  });
});

describe("the current time", () => {
  it("is written in the hours rail, and the line across the day carries no text over the visits", () => {
    act(() => root.render(h("div", null, h(NowTime, { tz: "UTC", timeFormat: "12h" }), h(NowLine, { tz: "UTC" }))));
    expect(host.querySelector("[data-now-time]")!.textContent).toBe("2:30");
    expect(host.querySelector("[data-now-line]")!.textContent).toBe("");
    expect(host.querySelector<HTMLElement>("[data-now-line]")!.style.top).toBe(host.querySelector<HTMLElement>("[data-now-time]")!.style.top);
  });
  it("puts no word or time of its own over a visit that is under way", () => {
    const today = h(DayColumn as never, { ...(column([visit("a", "confirmed", "14:00")]) as { props: object }).props, isToday: true } as never);
    act(() => root.render(column([visit("a", "confirmed", "14:00")])));
    const without = host.textContent;
    act(() => root.render(today));
    expect(host.querySelector("[data-now-line]")).not.toBeNull();
    expect(host.textContent).toBe(without);
  });
  it.each([
    ["14:10", 14], ["14:27", 14], ["14:56", 15], ["14:28", null], ["14:55", null],
  ])("at %s no hour is cut in half by the time", (clock, hour) => {
    vi.setSystemTime(new Date(`2026-11-17T${clock}:00.000Z`));
    act(() => root.render(h(NowTime, { tz: "UTC", timeFormat: "24h" })));
    const covered = host.querySelector<HTMLElement>("[data-covered-hour]");
    expect(covered?.style.top ?? null).toBe(hour === null ? null : `${(hour - 6) * 60 + 2}px`);
    expect(host.textContent).toBe(clock);
  });
  it("keeps the whole dot inside the day, clear of the hours column", () => {
    act(() => root.render(h(NowLine, { tz: "UTC" })));
    const dot = host.querySelector("[data-now-dot]")!.className;
    expect(dot).toContain("left-0");
    expect(dot).not.toContain("-translate-x-");
  });
  it("follows the studio's 24 hour clock", () => {
    act(() => root.render(h(NowTime, { tz: "UTC", timeFormat: "24h" })));
    expect(host.textContent).toBe("14:30");
  });
  it("is absent outside the hours the calendar draws", () => {
    vi.setSystemTime(new Date("2026-11-17T03:00:00.000Z"));
    act(() => root.render(h("div", null, h(NowTime, { tz: "UTC", timeFormat: "24h" }), h(NowLine, { tz: "UTC" }))));
    expect(host.textContent).toBe("");
    expect(host.querySelector("[data-now-line]")).toBeNull();
  });
});

describe("a visit opened from the overlap chooser", () => {
  it("closes the chooser at once and opens the visit that was pressed", () => {
    act(() => root.render(column([visit("a", "confirmed", "16:00"), visit("b", "confirmed", "16:00", "Blake Example")])));
    click(button("Choose from 2 appointments"));
    expect(host.querySelector('[role="dialog"]')!.getAttribute("aria-label")).toBe("Choose an appointment");
    click(button("Blake Example"));
    expect([...host.querySelectorAll('[role="dialog"]')].map((d) => d.getAttribute("aria-label"))).toEqual(["Appointment preview"]);
  });
});

describe("selecting a calendar range", () => {
  const send = (type: string, clientY: number, pointerId = 1) => {
    const event = Object.assign(new MouseEvent(type, { bubbles: true, clientY }), { pointerId, pointerType: "mouse" });
    act(() => { button("Open quick-book draft").dispatchEvent(event); });
  };

  it("marks the start at once, resizes in either direction and commits the displayed range", () => {
    act(() => root.render(column([])));
    send("pointerdown", 122);
    expect(host.textContent).toContain("8:00 AM");
    send("pointermove", 147);
    expect(host.textContent).toContain("8:00 AM to 8:30 AM · 30 min");
    send("pointermove", 80);
    expect(host.textContent).toContain("7:15 AM to 8:15 AM · 60 min");
    send("pointerup", 80);
    expect(host.querySelector('[role="dialog"]')?.textContent).toContain("7:15 AM to 8:15 AM");
    expect(host.textContent).not.toContain("60 min");
  });

  it.each(["pointercancel", "lostpointercapture", "Escape"])("clears the range on %s without booking", (event) => {
    act(() => root.render(column([])));
    send("pointerdown", 120);
    send("pointermove", 179);
    send("pointercancel", 120, 2);
    expect(host.textContent).toContain("60 min");
    if (event === "Escape") {
      act(() => { button("Open quick-book draft").dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Escape" })); });
    } else send(event, 179);
    expect(host.textContent).not.toContain("60 min");
    send("pointerup", 179);
    expect(host.querySelector('[role="dialog"]')).toBeNull();
  });
});
