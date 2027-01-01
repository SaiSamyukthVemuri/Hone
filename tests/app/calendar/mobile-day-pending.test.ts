// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { Suspense, act, createElement, use, useState } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const nav = vi.hoisted(() => ({ pushed: [] as string[], go: null as null | ((href: string) => void) }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: (href: string) => {
      nav.pushed.push(href);
      nav.go?.(href);
    },
  }),
}));
const nothing = () => null;
vi.mock("@/app/(app)/calendar/MobileDayTimeline", () => ({ MobileDayTimeline: nothing }));
vi.mock("@/app/(app)/calendar/QuickBookDrawer", () => ({ QuickBookDrawer: nothing }));
vi.mock("@/app/(app)/calendar/QuickBlockDrawer", () => ({ QuickBlockDrawer: nothing }));
vi.mock("@/app/(app)/calendar/DragActionChooser", () => ({ DragActionChooser: nothing }));
vi.mock("@/app/(app)/calendar/TimedBlockEditDrawer", () => ({ TimedBlockEditDrawer: nothing }));
Element.prototype.scrollIntoView = () => {};
const { CalendarMobileDayView } = await import("@/app/(app)/calendar/CalendarMobileDayView");
type Props = Parameters<typeof CalendarMobileDayView>[0];

const week = Array.from({ length: 7 }, (_, i) => ({
  date: `2026-11-${String(1 + i).padStart(2, "0")}`,
  weekdayShort: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][i],
  monthDayLabel: `Nov ${1 + i}`,
  appts: [], timedBlocks: [], recurringBreaks: [], availability: null,
  closedDay: false, blocked: false, blockedReason: null, isToday: false,
}));
let arrive: () => void = () => {};
let gate: Promise<void> = Promise.resolve();
function Destination({ href }: { href: string | null }) {
  if (href !== null) use(gate);
  return createElement("p", { "data-testid": "page" }, href ?? "start");
}
function Screen({ initialDate }: { initialDate: string }) {
  const [href, setHref] = useState<string | null>(null);
  nav.go = setHref;
  return createElement(
    Suspense,
    { fallback: "blank" },
    createElement(CalendarMobileDayView, {
      days: week, initialDate, today: "2026-12-22", tz: "America/Toronto", timeFormat: "12h",
      isOwner: true, practitionerCapacityEnabled: true, currentPractitionerId: "p1", currentPractitionerName: "Test",
      clients: [], services: [], returnTo: "", selectionParam: "p1,p2", timeGrid: true,
    } as Props),
    createElement(Destination, { href }),
  );
}
let root: Root | null = null;
let host: HTMLElement;
async function mount(initialDate: string) {
  nav.pushed.length = 0;
  gate = new Promise<void>((resolve) => { arrive = resolve; });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(Screen, { initialDate })));
}
afterEach(() => {
  act(() => root?.unmount());
  host.remove();
});
const button = (name: string) =>
  [...host.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === name || b.textContent === name)!;
const tap = (el: Element) => act(async () => void el.dispatchEvent(new MouseEvent("click", { bubbles: true })));
const busy = () => [...host.querySelectorAll('button[aria-busy="true"]')];
const page = () => host.querySelector('[data-testid="page"]')!.textContent;

describe("leaving the loaded week from the phone calendar answers the tap at once", () => {
  it.each([
    ["Next day", "2026-11-07", "day=2026-11-08"],
    ["Previous day", "2026-11-01", "day=2026-10-31"],
    ["Today", "2026-11-04", "view=week"],
  ])("%s marks only the tapped button until the new week arrives", async (name, from, target) => {
    await mount(from);
    const tapped = button(name);
    expect(busy()).toEqual([]);
    await tap(tapped);
    expect(page()).toBe("start");
    expect(busy()).toEqual([tapped]);
    expect(host.querySelectorAll(".animate-spin")).toHaveLength(1);
    expect(tapped.querySelector(".animate-spin")).not.toBeNull();
    expect(host.querySelector('[role="status"]')!.textContent).toBe("Opening…");
    expect(nav.pushed).toHaveLength(1);
    expect(nav.pushed[0]).toContain(target);
    expect(nav.pushed[0]).toContain("layout=grid");
    expect(nav.pushed[0]).toContain("people=");
    await act(async () => arrive());
    expect(page()).toBe(nav.pushed[0]);
    expect(busy()).toEqual([]);
    expect(host.querySelector(".animate-spin")).toBeNull();
  });
  it("ignores another tap out of the week while one is opening", async () => {
    await mount("2026-11-07");
    await tap(button("Next day"));
    await tap(button("Next day"));
    await tap(button("Today"));
    expect(nav.pushed).toHaveLength(1);
  });
  it("keeps steps inside the week instant, with no request and no mark", async () => {
    await mount("2026-11-03");
    await tap(button("Next day"));
    expect(host.querySelector('[data-selected="true"]')!.textContent).toContain("4");
    expect(nav.pushed).toEqual([]);
    expect(busy()).toEqual([]);
  });
});
