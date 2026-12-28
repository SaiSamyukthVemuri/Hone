// @vitest-environment jsdom
import { act, createElement, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLeftDrawerSwipe } from "@/components/motion/use-left-drawer-swipe";

let root: Root;
let host: HTMLDivElement;
let drawer: HTMLElement;
const close = vi.fn();
function Panel({ open }: { open: boolean }) {
  const ref = useRef<HTMLElement>(null);
  useLeftDrawerSwipe(ref, open, close);
  return createElement("aside", { ref }, createElement("button", null, "Browse"));
}
function pointer(type: string, x: number, y = 50, target = drawer, options: PointerEventInit = {}) {
  target.dispatchEvent(new PointerEvent(type, {
    bubbles: true, isPrimary: true, pointerType: "touch", pointerId: 1, clientX: x, clientY: y, ...options,
  }));
}
const offset = () => drawer.style.getPropertyValue("--drawer-pull");
beforeEach(() => {
  close.mockClear();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  act(() => root.render(createElement(Panel, { open: true })));
  drawer = host.querySelector("aside")!;
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("left drawer touch dismissal", () => {
  it("tracks a finger, returns on a short pull and closes once on release", () => {
    pointer("pointerdown", 220);
    pointer("pointermove", 180);
    expect(offset()).toBe("translateX(-40px)");
    pointer("pointerup", 180);
    expect(offset()).toBe("");
    pointer("pointerdown", 215);
    pointer("pointermove", 110);
    expect(close).not.toHaveBeenCalled();
    pointer("pointerup", 110);
    expect(offset()).toBe("");
    expect(close).toHaveBeenCalledTimes(1);
  });

  it.each(["pointercancel", "lostpointercapture", "blur", "resize"])("clears a pull on %s", (kind) => {
    pointer("pointerdown", 220);
    pointer("pointermove", 120);
    if (kind === "resize") act(() => root.render(createElement(Panel, { open: false })));
    else if (kind === "blur") window.dispatchEvent(new Event("blur"));
    else pointer(kind, 120);
    pointer("pointerup", 120);
    expect(offset()).toBe("");
    expect(close).not.toHaveBeenCalled();
  });

  it("leaves controls, vertical scrolling, mouse input and multi-touch alone", () => {
    pointer("pointerdown", 220, 50, drawer.querySelector("button")!);
    pointer("pointerup", 50);
    pointer("pointerdown", 220);
    pointer("pointermove", 210, 170);
    pointer("pointerup", 50);
    pointer("pointerdown", 220, 50, drawer, { pointerType: "mouse" });
    pointer("pointerup", 50);
    pointer("pointerdown", 220);
    pointer("pointerdown", 185, 50, drawer, { isPrimary: false, pointerId: 2 });
    pointer("pointerup", 50);
    expect(close).not.toHaveBeenCalled();
  });

  it("allows dismissal without travel in reduced motion", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    act(() => root.render(createElement(Panel, { open: false })));
    act(() => root.render(createElement(Panel, { open: true })));
    pointer("pointerdown", 210);
    pointer("pointermove", 60);
    expect(offset()).toBe("");
    pointer("pointerup", 60);
    expect(close).toHaveBeenCalledTimes(1);
  });
});
