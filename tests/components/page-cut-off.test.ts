// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ path: "/financials/books" }));
vi.mock("next/navigation", () => ({ usePathname: () => h.path }));

import { PageCutOff } from "@/components/page-cut-off";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLElement;
let state: DocumentReadyState;
const show = () => act(() => { root.render(createElement(PageCutOff)); });
const pass = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const arrive = () => act(() => { state = "interactive"; document.dispatchEvent(new Event("DOMContentLoaded")); });

beforeEach(() => {
  vi.useFakeTimers();
  h.path = "/financials/books";
  state = "loading";
  Object.defineProperty(document, "readyState", { configurable: true, get: () => state });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); Reflect.deleteProperty(document, "readyState"); vi.useRealTimers(); });

it("offers to reload when the rest of the page never arrives", () => {
  show();
  pass(19_000);
  expect(host.textContent).toBe("");
  pass(1_000);
  expect(host.textContent).toContain("Part of this page hasn't arrived.");
  expect(host.querySelector("button")!.textContent).toBe("Reload page");
});

it("stays away when the page arrives in time", () => {
  show();
  pass(5_000);
  arrive();
  pass(60_000);
  expect(host.textContent).toBe("");
});

it("goes away when a slow page arrives after all", () => {
  show();
  pass(20_000);
  arrive();
  expect(host.textContent).toBe("");
});

it("stays away on a page that had arrived before", () => {
  state = "complete";
  show();
  pass(60_000);
  expect(host.textContent).toBe("");
});

it.each([["before the 20 seconds are over", 5_000], ["after the line has shown", 20_000]])("stays away for good when the person opens another page %s and comes back", (_when, ms) => {
  show();
  pass(ms);
  h.path = "/calendar";
  show();
  expect(host.textContent).toBe("");
  h.path = "/financials/books";
  show();
  pass(60_000);
  expect(host.textContent).toBe("");
});
