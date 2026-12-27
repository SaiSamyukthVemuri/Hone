// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// NAV-SPEED-01: an in-app link click paints the bar at once (the under-100 ms
// acknowledgement), the bar finishes when the URL changes, and clicks that do
// not navigate in-app never start it.

const nav = vi.hoisted(() => ({ pathname: "/dashboard", search: "" }));
vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useSearchParams: () => new URLSearchParams(nav.search),
}));

import { BAR_RESET_MS, BAR_UI_MS, NavigationProgress } from "@/app/(app)/NavigationProgress";
import { NAVIGATION_HELD_EVENT } from "@/lib/navigation/held-event";

let root: Root | null = null;
let host: HTMLElement | null = null;

const render = () => act(() => root!.render(createElement(NavigationProgress)));
const phase = () => document.querySelector('[data-testid="navigation-progress"]')?.getAttribute("data-phase");

function link(href: string, attrs: Record<string, string> = {}) {
  const a = document.createElement("a");
  a.href = href;
  for (const [k, v] of Object.entries(attrs)) a.setAttribute(k, v);
  a.textContent = "go";
  // Next's <Link> cancels the default and routes client-side; mirror that so
  // jsdom does not try to navigate.
  a.addEventListener("click", (e) => e.preventDefault());
  document.body.append(a);
  return a;
}

function click(el: Element, init: MouseEventInit = {}) {
  act(() => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...init }));
    vi.advanceTimersByTime(0);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  window.history.replaceState(null, "", "/dashboard");
  nav.pathname = "/dashboard";
  nav.search = "";
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  render();
});
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = "";
  root = null;
  host = null;
  vi.useRealTimers();
});

describe("the navigation progress bar", () => {
  it("starts on the click itself, before any response", () => {
    const bar = host!.querySelector<HTMLElement>('[data-testid="navigation-progress"] > div')!;
    expect(bar.style.opacity).toBe("0");
    expect(parseFloat(bar.style.transform.slice("scaleX(".length))).toBeGreaterThan(0);
    click(link("/clients"));
    expect(phase()).toBe("loading");
    expect(bar.style.opacity).toBe("1");
  });

  it("finishes when the URL changes, then clears", () => {
    click(link("/clients"));
    nav.pathname = "/clients";
    render();
    expect(phase()).toBe("done");
    act(() => {
      vi.advanceTimersByTime(BAR_RESET_MS);
    });
    expect(phase()).toBe("idle");
  });

  it("treats a query-only change as a navigation", () => {
    click(link("/dashboard?day=2026-12-08"));
    expect(phase()).toBe("loading");
    nav.search = "day=2026-12-08";
    render();
    expect(phase()).toBe("done");
  });

  it("never starts for clicks that do not navigate in-app", () => {
    click(link("/dashboard"));
    click(link("/dashboard#notes"));
    click(link("https://example.test/elsewhere"));
    click(link("/clients", { target: "_blank" }));
    click(link("/receipt.pdf", { download: "" }));
    click(link("/clients"), { metaKey: true });
    click(link("/clients"), { button: 1 });
    click(link("/financials/analytics/overview/export.csv?range=30d"));
    expect(phase()).toBe("idle");
  });

  it("never starts when a leave guard cancels the click, whichever listener runs first", () => {
    const guard = (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      window.dispatchEvent(new CustomEvent(NAVIGATION_HELD_EVENT, { detail: e }));
    };
    document.addEventListener("click", guard, true);
    click(link("/clients"));
    expect(phase()).toBe("idle");

    act(() => root!.unmount());
    root = createRoot(host!);
    render();
    click(link("/clients"));
    document.removeEventListener("click", guard, true);
    expect(phase()).toBe("idle");
  });

  it("does not start after a navigation that committed before it could", () => {
    const a = link("/clients");
    act(() => {
      a.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
      window.history.pushState(null, "", "/clients");
    });
    nav.pathname = "/clients";
    render();
    act(() => {
      vi.advanceTimersByTime(0);
    });
    expect(phase()).toBe("idle");
  });

  it("clears itself if a click never navigates", () => {
    click(link("/clients"));
    act(() => {
      vi.advanceTimersByTime(12_000);
    });
    expect(phase()).toBe("idle");
  });
});

describe("the bar's motion (LAW 14, transform/opacity only)", () => {
  it("finishes on --hone-duration-ui, and the reset outlasts the delayed fade", () => {
    const css = readFileSync("app/globals.css", "utf8");
    const token = Number(css.match(/--hone-duration-ui:\s*(\d+)ms/)?.[1]);
    expect(token).toBeGreaterThan(0);
    expect(BAR_UI_MS).toBe(token);
    // The fade runs for one token after a half-token delay.
    expect(BAR_RESET_MS).toBeGreaterThan(BAR_UI_MS * 1.5);
  });

  it("animates transform and opacity, never width", () => {
    click(link("/clients"));
    const bar = host!.querySelector<HTMLElement>('[data-testid="navigation-progress"] > div')!;
    expect(bar.style.transform).toBe("scaleX(0.85)");
    expect(bar.style.width).toBe("");
    expect(bar.style.transition).not.toMatch(/width/);
    nav.pathname = "/clients";
    render();
    expect(bar.style.transform).toBe("scaleX(1)");
    expect(bar.style.opacity).toBe("0");
    expect(bar.style.transition).toContain("var(--hone-duration-ui)");
    expect(bar.style.transition).not.toMatch(/width/);
  });

  it("stays done until the fade has finished", () => {
    click(link("/clients"));
    nav.pathname = "/clients";
    render();
    act(() => {
      vi.advanceTimersByTime(BAR_UI_MS * 1.5);
    });
    expect(phase()).toBe("done");
    act(() => {
      vi.advanceTimersByTime(BAR_RESET_MS - BAR_UI_MS * 1.5);
    });
    expect(phase()).toBe("idle");
  });
});
