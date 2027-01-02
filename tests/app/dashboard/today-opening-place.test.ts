// @vitest-environment jsdom
import { act, createElement, StrictMode, type ComponentProps } from "react";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dayOrder } from "@/lib/dashboard/day-order";
import { aroundNow, rowsAt, type TodayRow as TodayRowFacts } from "@/lib/dashboard/today-list";
import { TODAY_PLACE_KEY } from "@/lib/dashboard/today-place";

vi.mock("@/app/(app)/dashboard/choice-actions", () => ({ chooseTodayViewAction: async () => undefined }));
const { TodayList } = await import("@/app/(app)/dashboard/today-list");
const { TodayHeading, TodayRows } = await import("@/app/(app)/dashboard/today-controls");
const { TodayRow } = await import("@/app/(app)/dashboard/today-row");
const { movedByHand, openingScript, openingSpot, putRowAt, rowToHold } = await import("@/app/(app)/dashboard/today-position");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Screen = { panel: boolean; height: number; header: number; aboveBar: number; bar: number; belowBar: number; list: number };
const PHONE: Screen = { panel: false, height: 844, header: 57, aboveBar: 260, bar: 60, belowBar: 56, list: 0 };
const SMALL_PHONE: Screen = { ...PHONE, height: 667 };
const PANEL: Screen = { panel: true, height: 900, header: 57, aboveBar: 180, bar: 60, belowBar: 40, list: 600 };
let screen = PHONE;
let heights: Record<string, number> = {};
let pageAt = 0;

const listOf = () => document.querySelector<HTMLElement>('[data-testid="today-list"]')!;
const rowsOf = () => [...document.querySelectorAll<HTMLElement>('[id^="appointment-"]')];
let whenOpen = 0;
const heightOf = (row: Element) => (heights[row.id.slice("appointment-".length)] ?? 100) + ((row as HTMLElement).dataset.open === "true" ? whenOpen : 0);
const firstRowAt = () => screen.aboveBar + screen.bar + screen.belowBar;
const total = () => rowsOf().reduce((sum, row) => sum + heightOf(row), 0);
const mostScroll = () => (screen.panel ? Math.max(0, total() - screen.list) : Math.max(0, firstRowAt() + total() + 400 - screen.height));

function rectOf(this: Element): DOMRect {
  const box = (top: number, height: number) => ({ top, height, bottom: top + height, left: 0, right: 300, width: 300, x: 0, y: top, toJSON: () => null });
  if (this.tagName === "HEADER") return box(0, screen.header);
  if (this.matches('[data-testid="today-bar"]')) return box(Math.max(screen.header, screen.aboveBar - pageAt), screen.bar);
  if (this.matches('[data-testid="today-list"]')) return box(firstRowAt() - pageAt, screen.panel ? screen.list : total());
  if (!this.id.startsWith("appointment-")) return box(0, 0);
  const all = rowsOf();
  const before = all.slice(0, all.indexOf(this as HTMLElement)).reduce((sum, row) => sum + heightOf(row), 0);
  return box(firstRowAt() - pageAt + before - (screen.panel ? listOf().scrollTop : 0), heightOf(this));
}

const seen = (id: string) => {
  const { top, bottom } = document.getElementById(`appointment-${id}`)!.getBoundingClientRect();
  const from = screen.panel ? firstRowAt() : screen.header + screen.bar;
  const to = screen.panel ? firstRowAt() + screen.list : screen.height;
  return top >= from - 0.5 && bottom <= to + 0.5;
};
const movedTo = () => (screen.panel ? listOf().scrollTop : pageAt);

const NOW = Date.parse("2026-11-04T15:05:00Z");
const at = (minutes: number) => new Date(Date.parse("2026-11-04T08:00:00Z") + minutes * 60_000).toISOString();
const slot = (i: number, over: Partial<TodayRowFacts> = {}): TodayRowFacts => ({
  id: `v${i}`, startsAt: at(i * 30), endsAt: at(i * 30 + 30), status: Date.parse(at(i * 30 + 30)) <= NOW ? "completed" : "confirmed", isMine: false, isCurrent: false, isNext: false, started: false, ...over,
});
const day = (count = 28) => Array.from({ length: count }, (_, i) => slot(i));
const CURRENT = "v14";

let host: HTMLElement;
let root: Root;
const page = (rows: readonly TodayRowFacts[], { isToday = true, now = NOW, key = "today" } = {}) =>
  createElement("section", null, createElement(TodayList, { key, rows, savedView: "compact", isToday, serverNow: now, placeKey: key } as ComponentProps<typeof TodayList> & { key: string },
    createElement(TodayHeading, { title: createElement("h2", null, "Today"), dateLabel: null, dayNavigation: null, scopeChoice: null, hasVisits: true }),
    createElement(TodayRows, { visits: rows.map(({ id }) => ({ id, visit: createElement(TodayRow, { id } as ComponentProps<typeof TodayRow>, createElement("a", { href: "#chart" }, id)) })) })));
const routerScrollsToTop = () => { pageAt = 0; };
const frame = () => act(async () => { await vi.advanceTimersByTimeAsync(40); });
async function openByLink(rows: readonly TodayRowFacts[], options?: Parameters<typeof page>[1]) {
  act(() => root.render(createElement("p", null, "Another page")));
  act(() => root.render(page(rows, options)));
  routerScrollsToTop();
  await frame();
}
function firstHtml(rows: readonly TodayRowFacts[], options?: Parameters<typeof page>[1]) {
  act(() => root.unmount());
  host.innerHTML = renderToString(page(rows, options));
}
const runScript = () => new Function(host.querySelector("script")!.textContent!)();
const wake = async (rows: readonly TodayRowFacts[], options?: Parameters<typeof page>[1]) => {
  act(() => { root = hydrateRoot(host, page(rows, options)); });
  await frame();
};

beforeEach(() => {
  screen = PHONE;
  heights = {};
  whenOpen = 0;
  pageAt = 0;
  vi.useFakeTimers({ now: NOW });
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduced-motion") || screen.panel, addEventListener: () => undefined, removeEventListener: () => undefined }));
  vi.stubGlobal("CSS", { supports: () => true });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(rectOf);
  vi.spyOn(Element.prototype, "getClientRects").mockImplementation(() => [{}] as unknown as DOMRectList);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(function (this: Element) { return this.matches('[data-testid="today-list"]') ? (screen.panel ? screen.list : total()) : 0; });
  const scrolled = new WeakMap<Element, number>();
  vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(function (this: Element) { return scrolled.get(this) ?? 0; });
  vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation(function (this: Element, to: number) { scrolled.set(this, Math.min(Math.max(to, 0), mostScroll())); });
  vi.spyOn(window, "scrollY", "get").mockImplementation(() => pageAt);
  vi.spyOn(window, "innerHeight", "get").mockImplementation(() => screen.height);
  const scrollPage = (to: number) => { pageAt = Math.min(Math.max(to, 0), screen.panel ? 0 : mostScroll()); };
  vi.stubGlobal("scrollBy", ({ top }: { top: number }) => scrollPage(pageAt + top));
  vi.stubGlobal("scrollTo", ({ top }: { top: number }) => scrollPage(top));
  Element.prototype.scrollBy = function (this: Element, { top }: { top: number }) { this.scrollTop += top; } as Element["scrollBy"];
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/dashboard");
  document.body.innerHTML = "<header></header><main></main>";
  host = document.querySelector("main")!;
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe.each([["a phone of 390 by 844", PHONE, 118], ["a phone of 375 by 667", SMALL_PHONE, 150], ["a list in its own panel", PANEL, 92]])("opening today on %s", (_name, on, height) => {
  beforeEach(() => {
    screen = on;
    heights = Object.fromEntries(day().map(({ id }) => [id, height]));
  });
  for (const [how, open] of [
    ["the first page load", async (rows: readonly TodayRowFacts[], now: number) => { firstHtml(rows, { now }); runScript(); const before = movedTo(); await wake(rows, { now }); expect(movedTo(), "nothing jumps when the app wakes").toBe(before); }],
    ["a link", async (rows: readonly TodayRowFacts[], now: number) => openByLink(rows, { now })],
  ] as const) {
    it(`by ${how}: the current visit is on the screen, with the visit before it above and the next client below`, async () => {
      await open(day(), NOW);
      expect([seen("v13"), seen(CURRENT), seen("v15")]).toEqual([true, true, true]);
      expect(movedTo()).toBeGreaterThan(0);
    });
    it(`by ${how}: with nobody here the next client, and after the last visit the last one`, async () => {
      const gap = day().map((row) => (row.id === CURRENT ? { ...row, status: "completed" as const } : row));
      await open(gap, NOW);
      expect([seen("v14"), seen("v15"), seen("v16")]).toEqual([true, true, true]);
      const over = day().map((row) => ({ ...row, status: "completed" as const }));
      await openByLink([], { key: "empty" });
      await openByLink(over, { now: Date.parse("2026-11-04T23:30:00Z") });
      expect([seen("v26"), seen("v27")]).toEqual([true, true]);
    });
  }
  it("a row above that gets lower while the app wakes does not leave the visits half under the heading", async () => {
    firstHtml(day());
    runScript();
    heights.v2 = height - 60;
    await wake(day());
    expect([seen("v13"), seen(CURRENT), seen("v15")]).toEqual([true, true, true]);
  });
  it("a page that corrects its own scrolling while it loads is still placed, a person who scrolls is not moved", async () => {
    const drift = () => { if (screen.panel) listOf().scrollTop -= 32; else pageAt -= 32; };
    firstHtml(day());
    runScript();
    const placed = movedTo();
    drift();
    await wake(day());
    expect(movedTo()).toBe(placed);
    firstHtml(day());
    if (screen.panel) listOf().scrollTop = 0; else pageAt = 0;
    runScript();
    window.dispatchEvent(new Event("touchmove"));
    drift();
    await wake(day());
    expect(movedTo()).toBe(placed - 32);
  });
  it("a current visit with long warnings is whole on the screen, the one before it moves up as far as needed", async () => {
    heights.v13 = 320;
    heights[CURRENT] = 280;
    await openByLink(day());
    expect(seen(CURRENT)).toBe(true);
    expect(document.getElementById("appointment-v13")!.getBoundingClientRect().bottom, "some of the visit before it still shows").toBeGreaterThan(screen.panel ? firstRowAt() : screen.header + screen.bar);
  });
  it("a day that starts now stays at its top", async () => {
    await openByLink(day().slice(14, 24));
    expect(movedTo()).toBe(0);
  });
  it("another day opens at its first visit", async () => {
    await openByLink(day(), { isToday: false });
    expect(movedTo()).toBe(0);
  });
  it("happens once: not after a save, a refresh, the clock or a status change, and not while somebody reads elsewhere", async () => {
    await openByLink(day());
    if (screen.panel) listOf().scrollTop = 40; else pageAt = 40;
    act(() => void (screen.panel ? listOf() : window).dispatchEvent(new Event("scroll")));
    for (const rows of [day(), day().map((row) => (row.id === CURRENT ? { ...row, status: "completed" as const } : row))]) {
      act(() => root.render(page(rows)));
      await frame();
      expect(movedTo()).toBe(40);
    }
    await act(async () => { await vi.advanceTimersByTimeAsync(3 * 60 * 60_000); });
    act(() => root.render(page(day(), { now: NOW + 3 * 60 * 60_000 })));
    await frame();
    expect(movedTo()).toBe(40);
  });
  it("coming back from a chart stands where the person was, not at now", async () => {
    await openByLink(day());
    if (screen.panel) listOf().scrollTop = 92 * 3; else pageAt = firstRowAt();
    const left = movedTo();
    act(() => rowsOf()[4]!.querySelector("a")!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));
    act(() => root.render(createElement("p", null, "The chart")));
    pageAt = 0;
    act(() => root.render(page(day())));
    routerScrollsToTop();
    await frame();
    expect(movedTo()).toBe(left);
  });
  it("Jump to now goes there again and gives that visit the focus", async () => {
    await openByLink(day());
    const opened = movedTo();
    if (screen.panel) listOf().scrollTop = 0; else pageAt = 0;
    act(() => document.querySelector<HTMLElement>('[data-testid="today-jump-to-now"]')!.click());
    expect(movedTo()).toBe(opened);
    expect(document.activeElement!.id).toBe(`appointment-${CURRENT}`);
  });
  it("a link to one visit and a page that was already scrolled are left alone", async () => {
    window.history.replaceState(null, "", "/dashboard#appointment-v3");
    firstHtml(day());
    runScript();
    await wake(day());
    expect(movedTo()).toBe(0);
    window.history.replaceState(null, "", "/dashboard");
    firstHtml(day());
    if (screen.panel) listOf().scrollTop = 55; else pageAt = 55;
    runScript();
    await wake(day());
    expect(movedTo()).toBe(55);
  });
});

describe("input before the first list hydrates", () => {
  const inputs = ["wheel", "touchmove", "mousedown", "keydown"];

  it.each(inputs)("keeps the position chosen by %s even when there is a saved place", async (event) => {
    screen = PANEL;
    window.sessionStorage.setItem(TODAY_PLACE_KEY, JSON.stringify({ key: "today", throughRow: true, row: "v2", offset: 0, pageTop: 0, open: [] }));
    firstHtml(day());
    runScript();
    expect(movedTo()).toBe(200);
    window.dispatchEvent(new Event(event));
    listOf().scrollTop = 375;
    await wake(day());
    expect(movedTo()).toBe(375);
  });

  it("stops recording window input on the old list when navigating away", async () => {
    screen = PANEL;
    firstHtml(day());
    runScript();
    const list = listOf();
    act(() => { root = hydrateRoot(host, createElement(StrictMode, null, page(day()))); });
    await frame();
    expect(listOf()).toBe(list);
    act(() => root.render(createElement("p", null, "Another page")));
    expect(list.isConnected).toBe(false);
    for (const event of inputs) {
      window.dispatchEvent(new Event(event));
      expect(movedByHand(list), event).toBe(false);
    }
  });
});

describe("keeping a visit in place while scrolling", () => {
  it("uses the first start below both phone bars, unless the partly covered visit was pressed", async () => {
    const rows = day();
    await openByLink(rows, { isToday: false });
    pageAt = firstRowAt() - 50;
    expect(rowToHold(listOf(), rows, null)).toEqual({ row: "v1", offset: 150 });
    expect(rowToHold(listOf(), rows, "v0")).toEqual({ row: "v0", offset: 50 });
    expect(rowToHold(listOf(), rows, "v9")).toEqual({ row: "v1", offset: 150 });
    heights.v0 = PHONE.height;
    expect(rowToHold(listOf(), rows, null)).toEqual({ row: "v0", offset: 50 });
  });

  it("ignores missing and collapsed visits when finding the first visible visit", async () => {
    screen = PANEL;
    const rows = day();
    await openByLink(rows, { isToday: false });
    const missing = rowsOf()[0]!;
    missing.remove();
    heights.v1 = 0;
    expect(rowToHold(listOf(), rows, null)).toEqual({ row: "v2", offset: 0 });
    listOf().scrollTop = 99;
    expect(rowToHold(listOf(), rows, "v0")).toEqual({ row: "v3", offset: 1 });
    expect(rowToHold(listOf(), rows, "v2")).toEqual({ row: "v2", offset: -99 });
    host.after(missing);
    expect(rowToHold(listOf(), rows, null)).toEqual({ row: "v3", offset: 1 });
  });

  it.each(["added", "v5"])("holds %s after a refresh, then the partly visible visit when pressed", async (id) => {
    screen = PANEL;
    const rows = day();
    await openByLink(rows, { isToday: false });
    const earlier = slot(3, { id, startsAt: at(85) });
    const refreshed = [...rows.slice(0, 3), earlier, ...rows.slice(3).filter((row) => row.id !== id)];
    const refresh = () => act(() => root.render(page(refreshed, { isToday: false })));
    refresh();
    const list = listOf();
    list.scrollTop = 220;
    act(() => void list.dispatchEvent(new Event("scroll")));
    heights.v2 = 130;
    heights[id] = 160;
    refresh();
    expect(list.scrollTop).toBe(250);
    act(() => rowsOf()[2]!.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    heights.v2 = 180;
    refresh();
    expect(list.scrollTop).toBe(250);
  });
});

it("on a phone without scroll anchoring, what opens above the list pushes the visits down while the top is in view, and moves nothing when it is not", async () => {
  vi.stubGlobal("CSS", { supports: () => false });
  await openByLink(day().slice(14, 24));
  expect(pageAt).toBe(0);
  screen = { ...PHONE, aboveBar: PHONE.aboveBar + 500 };
  act(() => root.render(page(day().slice(14, 24))));
  await frame();
  expect(pageAt, "the overview somebody opened stays in view").toBe(0);
  screen = PHONE;
  await openByLink(day());
  const left = pageAt;
  screen = { ...PHONE, aboveBar: PHONE.aboveBar + 500 };
  act(() => root.render(page(day())));
  await frame();
  expect(pageAt, "the visits being read stand still").toBe(left + 500);
});

it.each([[480, 550], [530, 530], [476, 430], [200, 900]])("two open visits, %i and %i px high, on a small phone: the present one is in sight after opening and after Jump to now", async (before, height) => {
  screen = { ...SMALL_PHONE, header: 69, bar: 65 };
  heights = { v13: before, [CURRENT]: height };
  const free = [screen.header + screen.bar, screen.height];
  const inSight = () => {
    const { top, bottom } = document.getElementById(`appointment-${CURRENT}`)!.getBoundingClientRect();
    return (top >= free[0]! - 0.5 && bottom <= free[1]! + 0.5) || Math.abs(top - free[0]!) < 1;
  };
  firstHtml(day());
  runScript();
  expect(inSight(), "by the script").toBe(true);
  await wake(day());
  expect(inSight(), "once the app is awake").toBe(true);
  await openByLink(day(), { key: "again" });
  expect(inSight(), "by a link").toBe(true);
  pageAt = 0;
  act(() => document.querySelector<HTMLElement>('[data-testid="today-jump-to-now"]')!.click());
  expect(inSight(), "after Jump to now").toBe(true);
});

it("at several visits at once the last one that came is on the screen, with the one before it and the next client", async () => {
  screen = PANEL;
  const rows = [...Array.from({ length: 10 }, (_, i) => slot(i)), slot(10, { id: "long", endsAt: at(480), status: "confirmed" }), slot(12), slot(13, { endsAt: at(450), status: "confirmed" }), slot(14), slot(15), slot(16), slot(17), slot(18), slot(19)];
  await openByLink(rows);
  expect(["long", "v12", "v13", "v14", "v15"].map(seen)).toEqual([true, true, true, true, true]);
});

it("the script in the first HTML and the app place every day the same way, with the present or next visit whole on the screen or at its top", () => {
  let seed = 7;
  const pick = (from: number, to: number) => { seed = (seed * 48271) % 2147483647; return from + (seed % (to - from + 1)); };
  for (let round = 0; round < 1500; round += 1) {
    screen = { panel: pick(0, 1) === 1, height: pick(480, 1100), header: 57, aboveBar: pick(100, 500), bar: pick(50, 100), belowBar: pick(0, 60), list: pick(300, 650) };
    const count = pick(1, 30);
    const slots = Array.from({ length: count }, (_, i) => slot(i, { startsAt: at(pick(0, 840)) })).map((row) => ({ ...row, endsAt: new Date(Date.parse(row.startsAt) + pick(15, 180) * 60_000).toISOString() }));
    const ids = dayOrder(slots.map((row) => ({ ...row, practitioner: "" })));
    const rows = rowsAt(ids.map((id) => slots.find((row) => row.id === id)!), NOW, true);
    heights = Object.fromEntries(ids.map((id) => [id, pick(80, pick(0, 1) ? 700 : 240)]));
    const around = aroundNow(rows, true)!;
    host.innerHTML = `<section><div data-testid="today-bar"></div><div data-testid="today-list"><ul>${ids.map((id) => `<li><div id="appointment-${id}"></div></li>`).join("")}</ul></div></section>`;
    pageAt = 0;
    const spot = openingSpot(listOf(), around);
    if (spot) putRowAt(listOf(), spot);
    const byApp = movedTo();
    pageAt = 0;
    listOf().scrollTop = 0;
    new Function(openingScript("today-list", "today", around))();
    expect(movedTo(), `round ${round}`).toBeCloseTo(byApp, 1);
    const now = document.getElementById(`appointment-${around.now}`)!.getBoundingClientRect();
    const [from, to] = screen.panel ? [firstRowAt(), firstRowAt() + screen.list] : [screen.header + screen.bar, screen.height];
    expect((now.top >= from - 0.5 && now.bottom <= to + 0.5) || Math.abs(now.top - from) < 1, `round ${round}: ${now.top} to ${now.bottom} of ${from} to ${to}`).toBe(true);
  }
}, 60_000);

it.each([["a list in its own panel", PANEL], ["a phone without scroll anchoring", PHONE]])("my visits open and close by the clock above the visible part of %s, and the visits that are read stand still", async (_name, on) => {
  vi.stubGlobal("CSS", { supports: () => false });
  screen = on;
  whenOpen = 180;
  const mine = day().map((row) => ({ ...row, status: "confirmed" as const, isMine: true }));
  await openByLink(mine);
  const open = () => rowsOf().filter((row) => row.dataset.open === "true").map((row) => row.id.slice("appointment-".length));
  expect(open()).toEqual([CURRENT]);
  if (screen.panel) listOf().scrollTop = 2100; else pageAt = firstRowAt() + 2100;
  act(() => void (screen.panel ? listOf() : window).dispatchEvent(new Event("scroll")));
  const read = rowsOf().find((row) => row.getBoundingClientRect().top >= (screen.panel ? firstRowAt() : 0))!;
  const before = read.getBoundingClientRect().top;
  for (const next of ["v15", "v16", "v17"]) {
    await act(async () => { await vi.advanceTimersByTimeAsync(30 * 60_000); });
    expect(open()).toEqual([next]);
    expect(read.getBoundingClientRect().top, next).toBeCloseTo(before, 0);
  }
});

describe.each([["that keeps the place by itself", true], ["without scroll anchoring", false]])("my visit starts under the bar of a phone %s", (_name, anchors) => {
  const starts = [["just under the bar", 60], ["above the screen", 200]] as const;
  const day14 = (now: number) => day().map((row) => ({ ...row, status: Date.parse(row.endsAt) <= now ? "completed" as const : "confirmed" as const, isMine: row.id === CURRENT }));
  const topOf = (id: string) => document.getElementById(`appointment-${id}`)!.getBoundingClientRect().top;
  const byBrowser = () => document.documentElement.style.overflowAnchor;
  const isOpen = () => document.getElementById(`appointment-${CURRENT}`)!.dataset.open === "true";
  const put = (hidden: number) => {
    pageAt += topOf(CURRENT) - (screen.header + screen.bar - hidden);
    act(() => void window.dispatchEvent(new Event("scroll")));
  };
  beforeEach(() => {
    vi.stubGlobal("CSS", { supports: () => anchors });
    whenOpen = 280;
  });
  it.each(starts)("%s: it closes, and the visits below stand still at once", async (_where, hidden) => {
    await openByLink(day14(NOW));
    put(hidden);
    const before = topOf("v15");
    await act(async () => { await vi.advanceTimersByTimeAsync(Date.parse(at(450)) - Date.now() + 1); });
    expect([isOpen(), listOf().dataset.still, byBrowser()]).toEqual([false, "", "none"]);
    expect(topOf("v15")).toBeCloseTo(before, 0);
    await frame();
    expect(byBrowser(), "the browser may keep the place again").toBe("");
  });
  it.each(starts.slice(0, 1))("%s: it opens, and the visits below stand still at once", async (_where, hidden) => {
    vi.setSystemTime(NOW - 10 * 60_000);
    await openByLink(day14(Date.now()), { now: Date.now() });
    expect(isOpen()).toBe(false);
    put(hidden);
    const before = topOf("v15");
    await act(async () => { await vi.advanceTimersByTimeAsync(Date.parse(at(420)) - Date.now() + 1); });
    expect([isOpen(), listOf().dataset.still, byBrowser()]).toEqual([true, "", "none"]);
    expect(topOf("v15")).toBeCloseTo(before, 0);
  });
});

it("a stored place that belongs to another day or person moves nothing", async () => {
  window.sessionStorage.setItem(TODAY_PLACE_KEY, JSON.stringify({ key: "other", throughRow: true, row: "v2", offset: 0, pageTop: 0, open: [] }));
  firstHtml(day());
  runScript();
  expect(seen(CURRENT)).toBe(true);
});
