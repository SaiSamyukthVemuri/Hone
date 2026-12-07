// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WaitlistNavLink } from "@/components/waitlist/waitlist-nav-link";

// HON-109 (Codex P2 on #1843): the press acknowledgement belongs to a navigation that REPLACES the document. A link that only changes the fragment
// ("/waitlist#entry-…" while on "/waitlist#follow-up") completes at once and fires no pageshow, so it must never show the spinner or aria-busy.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const stop = (e: Event) => e.preventDefault(); // no real navigation in jsdom; runs AFTER React's own handler (the root container is below document)
beforeEach(() => {
  window.history.replaceState(null, "", "/waitlist#follow-up");
  document.addEventListener("click", stop);
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
});
afterEach(() => { vi.useRealTimers(); act(() => root.unmount()); host.remove(); document.removeEventListener("click", stop); });

const mount = (href: string) => act(() => root.render(createElement(WaitlistNavLink, { href, "data-testid": "l" } as never, "Open")));
const link = () => host.querySelector("a") as HTMLAnchorElement;
const press = (init: MouseEventInit = {}) => act(() => { link().dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...init })); });
const acknowledged = () => link().getAttribute("aria-busy") === "true" && !!link().querySelector('[data-link-pending="true"]') && link().querySelector('[role="status"]')!.textContent === "Opening…";

describe("WaitlistNavLink acknowledges only a navigation that replaces the document", () => {
  it("a different page: acknowledged (spinner mark, aria-busy, the live string)", () => {
    mount("/waitlist/other"); press();
    expect(acknowledged()).toBe(true);
  });
  it("the same page with another query: acknowledged", () => {
    mount("/waitlist?filter=invited"); press();
    expect(acknowledged()).toBe(true);
  });
  for (const [name, href] of [["an absolute same-page fragment", "/waitlist#entry-1"], ["a bare fragment", "#entry-1"], ["a full URL with only the fragment changed", `${window.location.origin}/waitlist#entry-2`], ["an EMPTY fragment (href=\"#\", scroll to top)", "#"]] as const) {
    it(`${name}: NOT acknowledged, nothing left busy`, () => {
      mount(href); press();
      expect(link().getAttribute("aria-busy")).toBeNull();
      expect(link().querySelector('[data-link-pending="true"]')).toBeNull();
      expect(link().querySelector('[role="status"]')!.textContent).toBe("");
    });
  }
  it("a modified click is never acknowledged (it opens elsewhere)", () => {
    mount("/waitlist/other"); press({ ctrlKey: true });
    expect(link().getAttribute("aria-busy")).toBeNull();
  });
});

describe("a navigation that never completes does not leave the link busy", () => {
  const busy = () => link().getAttribute("aria-busy") === "true";
  it("Escape clears it", () => {
    mount("/waitlist/other"); press();
    expect(busy()).toBe(true);
    act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(busy()).toBe(false);
    expect(link().querySelector('[data-link-pending="true"]')).toBeNull();
    expect(link().querySelector('[role="status"]')!.textContent).toBe("");
  });
  it("it clears by itself after the timeout (Stop: no event reaches the page)", () => {
    vi.useFakeTimers();
    mount("/waitlist/other"); press();
    expect(busy()).toBe(true);
    act(() => { vi.advanceTimersByTime(14_000); });
    expect(busy(), "still within the allowance").toBe(true);
    act(() => { vi.advanceTimersByTime(1_500); });
    expect(busy()).toBe(false);
  });
  it("coming back to the tab clears it", () => {
    mount("/waitlist/other"); press();
    expect(busy()).toBe(true);
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(busy()).toBe(false);
  });
  it("a persisted pageshow (back/forward cache) still clears it", () => {
    mount("/waitlist/other"); press();
    const e = new Event("pageshow") as Event & { persisted: boolean }; Object.defineProperty(e, "persisted", { value: true });
    act(() => { window.dispatchEvent(e); });
    expect(busy()).toBe(false);
  });
  it("an href that cannot be resolved does not throw in the click handler: the press is acknowledged and recovers", () => {
    vi.useFakeTimers();
    mount("http://[bad"); press();
    expect(busy()).toBe(true);
    act(() => { vi.advanceTimersByTime(15_500); });
    expect(busy()).toBe(false);
  });
});
