// @vitest-environment jsdom
import { Suspense, act, createElement, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";

import { PendingGetForm, PendingSubmit } from "@/components/pending-get-form";

// HON-109: ROUTER mode (not native), mounted under a stub app router. The stub's push returns a promise that stays pending, and the navigation it stands for
// SUSPENDS the tree the way an app-router navigation waits for its server read, so the transition (and so the pending flag) lasts exactly as long as the promise.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let settle: (() => void) | null = null;
const push = vi.fn();

type Nav = { promise: Promise<void>; done: boolean };
function Gate({ nav }: { nav: Nav | null }): ReactNode {
  if (nav && !nav.done) throw nav.promise; // the navigation is still reading
  return null;
}
function Harness() {
  const [nav, setNav] = useState<Nav | null>(null);
  const router = {
    push: (href: string) => {
      push(href);
      const n: Nav = { done: false, promise: new Promise<void>((res) => { settle = () => { n.done = true; res(); }; }) };
      setNav(n);
      return n.promise;
    },
  };
  return createElement(
    AppRouterContext.Provider, { value: router as never },
    createElement(PendingGetForm, { action: "/financials/analytics" } as never,
      createElement("select", { name: "period", defaultValue: "month_to_date" }, createElement("option", { value: "month_to_date" }, "Month to date"), createElement("option", { value: "previous_month" }, "Previous month")),
      createElement("input", { name: "compare", defaultValue: "a b&c" }),
      createElement(PendingSubmit, { children: "Show" })),
    createElement(Suspense, { fallback: null }, createElement(Gate, { nav })),
  );
}

beforeEach(() => { push.mockClear(); settle = null; host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });

const form = () => host.querySelector("form") as HTMLFormElement;
const button = () => host.querySelector('button[type="submit"]') as HTMLButtonElement;
const submit = () => {
  const e = new Event("submit", { bubbles: true, cancelable: true });
  act(() => { form().dispatchEvent(e); });
  return e;
};

describe("PendingGetForm in router mode", () => {
  it("navigates ONCE through the router with the query the browser would have built, and the request is not a native submit", () => {
    act(() => root.render(createElement(Harness)));
    const e = submit();
    expect(e.defaultPrevented, "the router takes over from the browser's own submit").toBe(true);
    expect(push).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith("/financials/analytics?period=month_to_date&compare=a+b%26c");
  });

  it("shows pending for the whole navigation: busy form and button, disabled, the live string AND the visible spinner mark", () => {
    act(() => root.render(createElement(Harness)));
    expect(button().disabled).toBe(false);
    expect(host.querySelector("[data-pending-mark]")).toBeNull();
    submit();
    expect(form().getAttribute("aria-busy")).toBe("true");
    expect(button().getAttribute("aria-busy")).toBe("true");
    expect(button().disabled).toBe(true);
    expect(host.querySelector('[role="status"]')?.textContent).toBe("Loading…");
    const mark = host.querySelector('button [data-pending-mark="true"]');
    expect(mark, "the spinner mark is rendered inside the control").not.toBeNull();
    expect(mark!.getAttribute("aria-hidden")).toBe("true");
  });

  it("a second submit while the first is pending is prevented and does not push again", () => {
    act(() => root.render(createElement(Harness)));
    submit();
    expect(push).toHaveBeenCalledTimes(1);
    const second = submit();
    expect(second.defaultPrevented).toBe(true);
    expect(push).toHaveBeenCalledTimes(1);
  });

  it("pending clears when the transition ends, and the form can navigate again", async () => {
    act(() => root.render(createElement(Harness)));
    submit();
    expect(button().disabled).toBe(true);
    await act(async () => { settle!(); await Promise.resolve(); });
    expect(button().disabled).toBe(false);
    expect(button().getAttribute("aria-busy")).toBeNull();
    expect(form().getAttribute("aria-busy")).toBeNull();
    expect(host.querySelector("[data-pending-mark]")).toBeNull();
    expect(host.querySelector('[role="status"]')?.textContent).toBe("");
    submit();
    expect(push).toHaveBeenCalledTimes(2);
  });
});
