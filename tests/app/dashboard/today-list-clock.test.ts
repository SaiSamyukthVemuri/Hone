// @vitest-environment jsdom
import { act, createElement, useEffect, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useTodayList } from "@/app/(app)/dashboard/today-context";
import { TodayList } from "@/app/(app)/dashboard/today-list";
import type { TodayRow } from "@/lib/dashboard/today-list";

vi.mock("@/app/(app)/dashboard/choice-actions", () => ({ chooseTodayViewAction: vi.fn() }));

const serverNow = Date.parse("2026-11-04T12:00:00Z");
const visit: TodayRow = {
  id: "visit", status: "confirmed", isMine: true, isCurrent: false, isNext: false, started: false,
  startsAt: new Date(serverNow + 30_123).toISOString(),
  endsAt: new Date(serverNow + 90_123).toISOString(),
};

const commits = vi.fn();
function Visit() {
  const { list, row, isOpen } = useTodayList();
  const { isCurrent, isNext, started } = row(visit.id)!;
  useEffect(() => { commits(); });
  return createElement("div", { ref: list },
    createElement("div", { id: "appointment-visit" },
      createElement("button", { "aria-expanded": isOpen(visit.id) },
        isCurrent ? "Current" : isNext ? "Next" : started ? "Started" : "Upcoming")));
}

let host: HTMLDivElement;
let root: Root;
function show(row = visit, isToday = true) {
  const props: ComponentProps<typeof TodayList> = {
    rows: [row], isToday, serverNow, savedView: "compact", placeKey: "test", children: createElement(Visit),
  };
  act(() => root.render(createElement(TodayList, props)));
}
const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const button = () => host.querySelector("button")!;

beforeEach(() => {
  vi.useFakeTimers({ now: serverNow + 3_600_000 });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("updates at the exact start and end without redrawing the visit on intervening ticks", () => {
  show();
  expect(button().textContent).toBe("Next");
  commits.mockClear();
  advance(30_122);
  expect(commits).not.toHaveBeenCalled();
  advance(1);
  expect(button().textContent).toBe("Current");
  expect(button().getAttribute("aria-expanded")).toBe("true");
  commits.mockClear();
  advance(59_999);
  expect(commits).not.toHaveBeenCalled();
  advance(1);
  expect(button().textContent).toBe("Started");
  expect(button().getAttribute("aria-expanded")).toBe("false");
});

it("checks again on a quiet tick when focus held an ended visit open", () => {
  show();
  advance(30_123);
  button().focus();
  advance(60_000);
  expect(button().textContent).toBe("Started");
  expect(button().getAttribute("aria-expanded")).toBe("true");
  button().blur();
  advance(30_000);
  expect(button().getAttribute("aria-expanded")).toBe("false");
});

it("catches up on visibility and uses refreshed rows even in the same interval", () => {
  show();
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  advance(45_000);
  expect(button().textContent).toBe("Next");
  visibility.mockReturnValue("visible");
  act(() => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(button().textContent).toBe("Current");
  show({ ...visit, status: "cancelled" });
  expect(button().textContent).toBe("Started");
  show(visit, false);
  expect(button().textContent).toBe("Current");
  advance(90_000);
  expect(button().textContent).toBe("Current");
});
