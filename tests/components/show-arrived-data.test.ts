// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, Profiler } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ShowArrivedData } from "@/components/show-arrived-data";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let arrive: (entries: { name: string; initiatorType: string }[]) => void = () => undefined;
const disconnect = vi.fn();
class FakeObserver {
  static supportedEntryTypes = ["resource"];
  constructor(told: (list: { getEntries: () => unknown[] }) => void) {
    arrive = (entries) => told({ getEntries: () => entries });
  }
  observe() {}
  disconnect = disconnect;
}

let root: Root;
const updates = vi.fn();
const mount = () => act(() => root.render(createElement(Profiler, { id: "page", onRender: updates }, createElement(ShowArrivedData))));
const wait = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("PerformanceObserver", FakeObserver);
  updates.mockClear();
  root = createRoot(document.createElement("div"));
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("data that arrived is shown without another click", () => {
  it("changes the page shortly after an answer from the app has arrived, then stops", () => {
    mount();
    updates.mockClear();
    arrive([{ name: `${window.location.origin}/dashboard`, initiatorType: "fetch" }]);
    expect(updates).not.toHaveBeenCalled();
    wait(50);
    expect(updates).toHaveBeenCalledTimes(1);
    wait(500);
    wait(2_000);
    expect(updates).toHaveBeenCalledTimes(3);
    wait(60_000);
    expect(updates).toHaveBeenCalledTimes(3);
  });

  it("does nothing for pictures, other sites and error reports", () => {
    mount();
    updates.mockClear();
    arrive([
      { name: `${window.location.origin}/logo.png`, initiatorType: "img" },
      { name: "https://elsewhere.example/x", initiatorType: "fetch" },
      { name: `${window.location.origin}/monitoring?o=1`, initiatorType: "fetch" },
    ]);
    wait(60_000);
    expect(updates).not.toHaveBeenCalled();
  });

  it("works without the browser feature, and stops watching when the page goes", () => {
    mount();
    act(() => root.render(null));
    expect(disconnect).toHaveBeenCalled();
    vi.stubGlobal("PerformanceObserver", undefined);
    expect(mount).not.toThrow();
  });
});
