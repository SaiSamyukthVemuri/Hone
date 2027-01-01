// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup, renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { practicePeriods } from "../../helpers/practice-snapshot-view";

const h = vi.hoisted(() => ({ path: "/dashboard", loaded: 0 }));
vi.mock("next/navigation", () => ({ usePathname: () => h.path }));
vi.mock("@/components/practice-snapshot/snapshot-figures", async (real) => (h.loaded++, await real()));
const { SnapshotAction } = await import("@/app/(app)/dashboard/snapshot-action");

const AMOUNT = /[$€£¥]\s?\d|\d+\.\d{2}\b/;
const ask = vi.fn();
let host: HTMLElement, root: Root;
const show = () => act(async () => root.render(createElement(SnapshotAction, { studioId: "s1" })));
const button = () => host.querySelector<HTMLButtonElement>('[data-testid="snapshot-action"]')!;
const panel = () => host.querySelector('[data-testid="snapshot-panel"]');
const press = () => act(async () => button().click());
const figures = () => vi.waitFor(async () => { await act(async () => {}); expect(host.textContent).toContain("$481.73"); });

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  h.path = "/dashboard";
  ask.mockReset().mockImplementation(async () => Response.json(practicePeriods("$481.73")));
  vi.stubGlobal("fetch", ask);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

describe("Practice snapshot in the dashboard header", () => {
  it("shows no amount, asks for none and does not even load the figures until it is pressed", async () => {
    const html = renderToString(createElement(SnapshotAction, { studioId: "s1" })) + renderToStaticMarkup(createElement(SnapshotAction, { studioId: "s1" }));
    expect(html).not.toMatch(AMOUNT);
    await show();
    expect([host.innerHTML.match(AMOUNT), panel(), ask.mock.calls.length, h.loaded]).toEqual([null, null, 0, 0]);
    expect([button().getAttribute("aria-label"), button().getAttribute("aria-expanded")]).toEqual(["Practice snapshot", "false"]);
  });
  it("one press opens the figures at once with a loading state, and moves focus into the window", async () => {
    let answer!: (r: Response) => void;
    ask.mockImplementation(() => new Promise<Response>((done) => (answer = done)));
    await show();
    await press();
    expect([panel()?.getAttribute("role"), button().getAttribute("aria-expanded"), document.activeElement]).toEqual(["dialog", "true", panel()]);
    await vi.waitFor(async () => { await act(async () => {}); expect(ask).toHaveBeenCalledTimes(1); });
    expect(panel()!.textContent).toContain("Loading");
    await act(async () => answer(Response.json(practicePeriods("$481.73"))));
    await figures();
  });
  it.each([
    ["the button", () => button().click()],
    ["Escape", () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))],
    ["a press outside", () => document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }))],
    ["going back", () => window.dispatchEvent(new PopStateEvent("popstate"))],
  ])("closing with %s drops the figures, and opening again asks again", async (_how, close) => {
    await show();
    await press();
    await figures();
    await act(async () => close());
    expect([panel(), host.innerHTML.match(AMOUNT)]).toEqual([null, null]);
    const before = ask.mock.calls.length;
    await press();
    await figures();
    expect(ask.mock.calls.length).toBe(before + 1);
  });
  it("closes when the page changes", async () => {
    await show();
    await press();
    await figures();
    h.path = "/calendar";
    await show();
    expect(panel()).toBeNull();
  });
});
