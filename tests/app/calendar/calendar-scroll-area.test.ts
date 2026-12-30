// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CalendarScrollArea } from "@/app/(app)/calendar/CalendarScrollArea";
import { CalendarOpeningMarker, OpeningContext } from "@/app/(app)/calendar/CalendarOpeningPreview";

let host: HTMLDivElement;
let root: Root;
const viewport = Object.assign(new EventTarget(), { matches: true });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  viewport.matches = true;
  vi.stubGlobal("matchMedia", (query: string) => {
    expect(query).toBe("screen and (width < 48rem)");
    return viewport;
  });
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function grid(period = "first", firstHour = 9, desktopOnly = true) {
  return createElement(CalendarScrollArea, { period, firstHour, desktopOnly },
    createElement("button", null, period));
}

function resize(narrow: boolean) {
  viewport.matches = narrow;
  act(() => { viewport.dispatchEvent(new Event("change")); });
}

describe("CalendarScrollArea", () => {
  it("reveals the latest week on the first wide view and preserves manual scrolling", () => {
    root = createRoot(host);
    act(() => root.render(grid()));
    const area = host.querySelector<HTMLElement>("[data-calendar-scroll-area]")!;
    expect(area.childElementCount).toBe(0);
    act(() => root.render(grid("second", 8)));
    expect(area.childElementCount).toBe(0);

    act(() => {
      viewport.matches = false;
      viewport.dispatchEvent(new Event("change"));
      expect(area.textContent).toBe("second");
    });
    const visit = area.querySelector("button")!;
    area.scrollTop = 321;
    resize(true);
    act(() => root.render(grid("second", 10)));
    resize(false);
    expect(area.querySelector("button")).toBe(visit);
    expect(area.scrollTop).toBe(321);

    act(() => root.render(grid("third", 11)));
    expect(area.scrollTop).toBe(300);
  });

  it("handles a rotation between render and the first layout effect", () => {
    root = createRoot(host);
    act(() => root.render(createElement("div", null,
      createElement("div", { ref: () => { viewport.matches = false; } }),
      grid(),
    )));
    expect(host.textContent).toBe("first");
  });

  it("mounts a selected opening while hidden so rotation does not trigger a late auto-scroll", () => {
    const opening = {
      date: "2027-02-14", localTime: "18:00", start: "2027-02-14T23:00:00Z", end: "2027-02-14T23:30:00Z",
      practitionerId: "p1", practitionerName: "Staff", serviceId: "s1",
    };
    const view = (selected: boolean) => createElement(OpeningContext.Provider, {
      value: { opening: selected ? opening : null, booking: false, openBooking: vi.fn(), dismiss: vi.fn(), booked: vi.fn() },
    }, createElement(CalendarScrollArea, { desktopOnly: true, period: opening.date, firstHour: 9 },
      createElement(CalendarOpeningMarker, { date: opening.date, timeFormat: "12h" })));
    root = createRoot(host);
    act(() => root.render(view(false)));
    act(() => root.render(view(true)));
    const marker = host.querySelector("button");
    expect(marker).not.toBeNull();
    resize(false);
    expect(host.querySelector("button")).toBe(marker);
  });

  it("hydrates a narrow direct load in place and retains it through updates", async () => {
    host.innerHTML = renderToString(grid());
    const visit = host.querySelector("button");
    expect(visit).not.toBeNull();
    const onRecoverableError = vi.fn();
    await act(async () => { root = hydrateRoot(host, grid(), { onRecoverableError }); });
    expect(onRecoverableError).not.toHaveBeenCalled();
    act(() => root.render(grid("next")));
    expect(host.querySelector("button")).toBe(visit);
    expect(visit?.textContent).toBe("next");
  });

  it("has the week ready before the browser takes a print snapshot", () => {
    root = createRoot(host);
    act(() => root.render(grid()));
    expect(host.textContent).toBe("");
    act(() => {
      window.dispatchEvent(new Event("beforeprint"));
      expect(host.textContent).toBe("first");
    });
  });

  it.each(["wide", "day", "no media queries", "no change events"])("renders immediately for %s", mode => {
    if (mode === "wide") viewport.matches = false;
    if (mode === "no media queries") vi.stubGlobal("matchMedia", undefined);
    if (mode === "no change events") vi.stubGlobal("matchMedia", () => ({ matches: true }));
    root = createRoot(host);
    act(() => root.render(grid("first", 9, mode !== "day")));
    expect(host.textContent).toBe("first");
    expect(host.querySelector("div")?.scrollTop).toBe(180);
    resize(true);
    expect(host.textContent).toBe("first");
  });
});
