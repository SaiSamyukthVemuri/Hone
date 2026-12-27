// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup, renderToString } from "react-dom/server";

const { createElement: h, act } = await import("react");
const { createRoot, hydrateRoot } = await import("react-dom/client");
const { Card } = await import("@/components/ui/card");
const { SuccessCheck } = await import("@/components/ui/success-check");
const { INTERACTIVE_CARD, tabIndicatorClass } = await import("@/components/ui/control-base");
const { ContentSwap } = await import("@/components/motion/content-swap");
const { SaveStatus } = await import("@/components/sessions/save-status");
const { SaveStatus: SettingsSaveStatus } = await import("@/components/settings/save-status");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: ReturnType<typeof createRoot>;
const show = (el: ReturnType<typeof h>) => act(() => root.render(el));
beforeEach(() => {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
});
const drawn = () => host.querySelectorAll("svg .hone-check-draw").length;

describe("SuccessCheck", () => {
  it("is decoration beside the words, never a replacement for them", () => {
    const html = renderToStaticMarkup(h(SuccessCheck));
    expect(html).toMatch(/^<svg[^>]*aria-hidden="true"/);
    expect(html).not.toMatch(/role=|<title|aria-label/);
  });
  it("draws once by default, and stands still when asked", () => {
    expect(renderToStaticMarkup(h(SuccessCheck))).toContain("hone-check-draw");
    expect(renderToStaticMarkup(h(SuccessCheck, { still: true }))).not.toContain("hone-check-draw");
  });
  it("stays usable from server components", () => {
    expect(readFileSync("components/ui/success-check.tsx", "utf8")).not.toContain("use client");
  });
});

describe("Card", () => {
  it("looks interactive only when asked", () => {
    const plain = renderToStaticMarkup(h(Card, { children: "x" }));
    expect(plain).not.toMatch(/hover:|active:|cursor-|hone-transition/);
    const live = renderToStaticMarkup(h(Card, { interactive: true, children: "x" }));
    for (const c of INTERACTIVE_CARD.split(" ")) expect(live).toContain(c.replace(/&/g, "&amp;"));
  });
});

describe("tab indicator", () => {
  it("is always there and only its opacity and scale differ, so a tab never changes size", () => {
    const sized = (s: string) => s.split(" ").filter((c) => /^(h|w|m|p|border)-/.test(c));
    expect(sized(tabIndicatorClass(true))).toEqual(sized(tabIndicatorClass(false)));
    expect(tabIndicatorClass(true)).toContain("opacity-100");
    expect(tabIndicatorClass(false)).toContain("opacity-0");
  });
});

describe("ContentSwap", () => {
  const box = () => host.querySelector<HTMLElement>("[data-testid=box]")!;
  const swap = (key: string, extra = {}) => h(ContentSwap, { swapKey: key, "data-testid": "box", ...extra } as never, h("input"));

  it("does nothing on first render, then restarts the fade on every change without remounting", () => {
    show(swap("a"));
    const input = box().firstElementChild;
    expect(box().dataset.swap).toBeUndefined();
    show(swap("a"));
    expect(box().dataset.swap).toBeUndefined();
    show(swap("b"));
    expect(box().dataset.swap).toBe("odd");
    show(swap("c"));
    expect(box().dataset.swap).toBe("even");
    expect(box().firstElementChild).toBe(input);
  });

  it("reveal fades content that arrives later, and never what the server already sent", () => {
    show(swap("a", { reveal: true }));
    expect(box().dataset.swap).toBe("odd");
    act(() => root.unmount());
    host.innerHTML = renderToString(swap("a", { reveal: true }));
    act(() => { root = hydrateRoot(host, swap("a", { reveal: true })); });
    expect(box().dataset.swap).toBeUndefined();
  });
});

describe("save status", () => {
  it("draws the tick only for a save the server just confirmed", () => {
    show(h(SaveStatus, { state: { status: "saved" } }));
    expect(drawn()).toBe(0);
    show(h(SaveStatus, { state: { status: "unsaved" } }));
    show(h(SaveStatus, { state: { status: "saved" } }));
    expect(drawn()).toBe(0);
    show(h(SaveStatus, { state: { status: "saving" } }));
    expect(drawn()).toBe(0);
    show(h(SaveStatus, { state: { status: "saved" } }));
    expect(drawn()).toBe(1);
    expect(host.textContent).toBe("Saved");
    show(h(SaveStatus, { state: { status: "failed", message: "x" } }));
    expect(drawn()).toBe(0);
  });
  it("settings: the tick sits beside the sentence, in the same line box", () => {
    show(h(SettingsSaveStatus, { state: { kind: "saving" } }));
    expect(drawn()).toBe(0);
    show(h(SettingsSaveStatus, { state: { kind: "saved" }, savedLabel: "Policy saved." }));
    expect(drawn()).toBe(1);
    expect(host.querySelector("[role=status]")!.textContent).toBe("Policy saved.");
  });
});
