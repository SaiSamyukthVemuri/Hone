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
const { PRESENCE_EXIT_MS } = await import("@/components/motion/presence");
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
  it("is absent outside the hours the calendar draws", () => {
    vi.setSystemTime(new Date("2026-11-17T03:00:00.000Z"));
    act(() => root.render(h("div", null, h(NowTime, { tz: "UTC", timeFormat: "24h" }), h(NowLine, { tz: "UTC" }))));
    expect(host.textContent).toBe("");
    expect(host.querySelector("[data-now-line]")).toBeNull();
  });
});

describe("calendar layers leave with the shared motion and hand focus back", () => {
  it("closing a preview keeps it on screen but inert, then removes it, with focus on the visit", () => {
    act(() => root.render(column([visit("a", "confirmed", "16:00")])));
    const card = button("Avery Sample");
    click(card);
    click(button("Close preview"));
    expect(host.querySelector('[data-presence="closing"]')!.hasAttribute("inert")).toBe(true);
    expect(document.activeElement).toBe(card);
    act(() => { vi.advanceTimersByTime(PRESENCE_EXIT_MS); });
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(card);
  });
  it("a preview opened from the overlap chooser gives focus back to the group it came from", () => {
    act(() => root.render(column([visit("a", "confirmed", "16:00"), visit("b", "confirmed", "16:00", "Blake Example")])));
    const group = button("Choose from 2 appointments");
    click(group);
    click(button("Blake Example"));
    act(() => { vi.advanceTimersByTime(PRESENCE_EXIT_MS); });
    click(button("Close preview"));
    act(() => { vi.advanceTimersByTime(PRESENCE_EXIT_MS); });
    expect(document.activeElement).toBe(group);
  });
});
