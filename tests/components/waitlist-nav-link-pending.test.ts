// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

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
afterEach(() => { act(() => root.unmount()); host.remove(); document.removeEventListener("click", stop); });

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
  for (const [name, href] of [["an absolute same-page fragment", "/waitlist#entry-1"], ["a bare fragment", "#entry-1"], ["a full URL with only the fragment changed", `${window.location.origin}/waitlist#entry-2`]] as const) {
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
