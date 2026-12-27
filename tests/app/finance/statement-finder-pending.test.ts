// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { Suspense, act, createElement, use, useState } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const nav = vi.hoisted(() => ({ pushed: [] as string[], go: null as null | ((href: string) => void) }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: (href: string) => {
      nav.pushed.push(href);
      nav.go?.(href);
    },
  }),
}));
const { ClientFinder } = await import("@/app/(app)/financials/statements/client-finder");

const clients = [
  { id: "c-ada", displayName: "Ada Lovelace", archived: false },
  { id: "c-adam", displayName: "Adam Smith", archived: false },
];
let arrive: () => void = () => {};
let gate: Promise<void> = Promise.resolve();
function Destination({ href }: { href: string | null }) {
  if (href !== null) use(gate);
  return createElement("p", { "data-testid": "page" }, href ?? "start");
}
function Screen() {
  const [href, setHref] = useState<string | null>(null);
  nav.go = setHref;
  return createElement(
    Suspense,
    { fallback: "blank" },
    createElement(ClientFinder, { month: "2026-11", monthLabel: "November 2026", clients, monthVisits: null, lastVisits: null, showMonthCount: false }),
    createElement(Destination, { href }),
  );
}
let root: Root | null = null;
let host: HTMLElement;
async function mount() {
  nav.pushed.length = 0;
  gate = new Promise<void>((resolve) => { arrive = resolve; });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(Screen)));
}
afterEach(() => {
  act(() => root?.unmount());
  host.remove();
});
const input = () => host.querySelector("input")!;
const page = () => host.querySelector('[data-testid="page"]')!.textContent;
const options = () => [...host.querySelectorAll<HTMLElement>("[role=option]")];
const status = () => host.querySelector('[role="status"]')!.textContent;
async function search(text: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    set.call(input(), text);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const mouseDown = (el: Element) => act(async () => void el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true })));
const press = (key: string) => act(async () => void input().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })));

describe("choosing a client in the statements finder answers before the next page arrives", () => {
  it("marks the choice and says who is opening while the page loads, then settles", async () => {
    await mount();
    await search("ada");
    expect(input().getAttribute("aria-busy")).toBeNull();
    await mouseDown(options()[0]);
    expect(page()).toBe("start");
    expect(input().getAttribute("aria-busy")).toBe("true");
    expect(host.querySelector(".animate-spin")).not.toBeNull();
    expect(options()[0].getAttribute("aria-selected")).toBe("true");
    expect(status()).toBe("Opening Ada Lovelace…");
    await act(async () => arrive());
    expect(page()).toBe(nav.pushed[0]);
    expect(input().getAttribute("aria-busy")).toBeNull();
    expect(host.querySelector(".animate-spin")).toBeNull();
    expect(input().value).toBe("");
    expect(options()).toHaveLength(0);
  });
  it("answers the Enter key the same way", async () => {
    await mount();
    await search("adam");
    await press("ArrowDown");
    await press("Enter");
    expect(input().getAttribute("aria-busy")).toBe("true");
    expect(host.querySelector(".animate-spin")).not.toBeNull();
    expect(status()).toBe("Opening Adam Smith…");
  });
  it("ignores a second choice while the first is opening", async () => {
    await mount();
    await search("ada");
    await mouseDown(options()[0]);
    await mouseDown(options()[1]);
    expect(nav.pushed).toHaveLength(1);
    expect(status()).toBe("Opening Ada Lovelace…");
  });
});
