// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ search: "" }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/calendar",
  useSearchParams: () => new URLSearchParams(nav.search),
}));
vi.mock("next/link", () => ({
  default: ({ href, children, className }: { href: string; children?: unknown; className?: string }) =>
    createElement("a", { href, className }, children as never),
  useLinkStatus: () => ({ pending: false }),
}));
vi.mock("@/app/(app)/calendar/CalendarFindTime", () => ({ CalendarFindTime: () => createElement("p", null, "Finder") }));

import { CalendarSidebar } from "@/app/(app)/calendar/CalendarSidebar";
import { SIDEBAR_STORAGE_KEY } from "@/lib/calendar/practitioner-selection";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const props = {
  studioId: "studio", viewerId: "p1", view: "day", anchorDate: "2026-12-22", selectedDate: "2026-12-22", today: "2026-12-22",
  practitioners: [], selectedIds: [], selectionParam: undefined, ownFirstId: null,
  insights: { label: "Tue, Dec 22", summary: "1 h", minutes: 60, count: 1 },
  findTime: { services: [], isOwner: true, hasDayView: true, timeFormat: "12h" },
  children: null,
} as unknown as ComponentProps<typeof CalendarSidebar>;

let host: HTMLDivElement;
let root: Root;
const at = (width: number) => {
  window.matchMedia = ((query: string) => ({
    matches: width >= Number(/min-width: (\d+)px/.exec(query)?.[1] ?? 0),
    addEventListener: () => {}, removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
};
const open = async () => { await act(async () => root.render(createElement(CalendarSidebar, props))); };
const toggle = () => host.querySelector<HTMLButtonElement>('[data-testid="calendar-sidebar-toggle"]')!;
const panel = () => host.querySelector('[data-testid="calendar-sidebar"]')!;

beforeEach(() => {
  nav.search = "";
  window.localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe("the calendars panel gives the day its width on an upright iPad", () => {
  it("starts hidden at 820 and shown at 1024 and wider", async () => {
    at(820);
    await open();
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(toggle().textContent).toContain("Calendars");
    expect(toggle().textContent).not.toContain("Hide");
    act(() => root.unmount());
    root = createRoot(host);
    at(1180);
    await open();
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
  });
  it("is hidden by the first paint already, so nothing moves", () => {
    const html = renderToStaticMarkup(createElement(CalendarSidebar, props));
    const cls = html.match(/id="calendar-sidebar"[^>]*class="([^"]*)"/)![1]!.split(" ");
    expect(cls).toContain("md:hidden");
    expect(cls).toContain("lg:block");
    expect(cls).not.toContain("md:block");
  });
  it("one press opens it, and that choice is kept", async () => {
    at(820);
    await open();
    await act(async () => toggle().click());
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    expect(panel().className).toContain("md:block");
    expect(window.localStorage.getItem(SIDEBAR_STORAGE_KEY)).toBe("open");
    act(() => root.unmount());
    root = createRoot(host);
    await open();
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
  });
  it("a panel somebody closed stays closed on a wide screen", async () => {
    window.localStorage.setItem(SIDEBAR_STORAGE_KEY, "closed");
    at(1440);
    await open();
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(panel().className).not.toContain("lg:block");
  });
  it("Find time still opens it at any width", async () => {
    nav.search = "find=1";
    at(820);
    await open();
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    expect(panel().textContent).toContain("Finder");
  });
});
