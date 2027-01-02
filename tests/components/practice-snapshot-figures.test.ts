// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SnapshotFigures } from "@/components/practice-snapshot/snapshot-figures";
import { practicePeriods } from "../helpers/practice-snapshot-view";

const ask = vi.fn();
let host: HTMLElement, root: Root;
const show = async () => { await act(async () => root.render(createElement(SnapshotFigures, { studioId: "s1" }))); await act(async () => {}); };
const named = (name: string) => [...host.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent) === name);
const press = async (name: string) => { await act(async () => named(name)!.click()); await act(async () => {}); };
const rows = () => [...host.querySelectorAll("tbody tr")].map((r) => [...r.children].map((c) => c.textContent));
const backs = () => ask.mock.calls.map(([url]) => new URL(url as string, "http://x").searchParams.get("back"));

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  ask.mockReset().mockImplementation(async (url: string) => {
    const back = Number(new URL(url, "http://x").searchParams.get("back"));
    return Response.json(practicePeriods(`$${back + 1}.00`, back));
  });
  vi.stubGlobal("fetch", ask);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

describe("the six figures", () => {
  it("the page's own HTML has the frame and no amount", () => {
    const html = renderToString(createElement(SnapshotFigures, { studioId: "s1" }));
    for (const part of ["Practice snapshot", "Today", "This week", "This month", "Booked value", "Net collected", "gross collected less refunds"]) expect(html).toContain(part);
    expect(html).not.toMatch(/\$\d/);
  });
  it("shows three periods with their dates, each booked and collected, for this page's studio", async () => {
    await show();
    expect(rows()).toEqual([["TodayDates 0-0", "$1.00", "$1.00"], ["This weekDates 0-1", "$1.00", "$1.00"], ["This monthDates 0-2", "$1.00", "$1.00"]]);
    expect(ask.mock.calls[0]![0]).toBe("/financials/overview/snapshot?back=0&page_studio=s1");
    expect(ask.mock.calls[0]![1]).toMatchObject({ cache: "no-store", credentials: "same-origin" });
  });
  it("goes earlier, later and back to today", async () => {
    await show();
    expect([named("Later")!.disabled, named("Back to today")]).toEqual([true, undefined]);
    await press("Earlier");
    expect(rows()[0]).toEqual(["YesterdayDates 1-0", "$2.00", "$2.00"]);
    await press("Earlier");
    expect(named("Earlier")!.disabled).toBe(true);
    await press("Later");
    await press("Back to today");
    expect([backs(), rows()[0]![0], named("Later")!.disabled]).toEqual([["0", "1", "2", "1", "0"], "TodayDates 0-0", true]);
  });
  it("keeps the last answer when answers arrive out of order", async () => {
    await show();
    const waiting: ((r: Response) => void)[] = [];
    ask.mockImplementation(() => new Promise<Response>((done) => waiting.push(done)));
    await press("Earlier");
    await press("Earlier");
    expect(host.querySelector("table")!.getAttribute("aria-busy")).toBe("true");
    await act(async () => waiting[1]!(Response.json(practicePeriods("$22.00", 2))));
    await act(async () => waiting[0]!(Response.json(practicePeriods("$11.00", 1))));
    expect(rows()[0]![1]).toBe("$22.00");
  });
  it("a figure that could not be read says so, and is never a zero", async () => {
    ask.mockImplementation(async () => Response.json(practicePeriods("$5.00", 0, { collected: { amount: null, notes: ["Could not be read"] } })));
    await show();
    expect(rows()[0]!.slice(1)).toEqual(["$5.00", "Could not be read"]);
  });
  it("a failed request shows no figure, old or new, and can be tried again", async () => {
    await show();
    ask.mockRejectedValueOnce(new Error("offline"));
    await press("Earlier");
    expect([host.querySelector('[role="alert"]')!.textContent, host.textContent!.match(/\$\d/)]).toEqual(["The figures did not load.Try again", null]);
    await press("Try again");
    expect([backs(), rows()[0]![1]]).toEqual([["0", "1", "1"], "$2.00"]);
  });
  it.each([[403, "Only the studio owner can see these figures."], [409, "You switched studio in another tab. Reload this page."]])("a %i answer says why and offers no retry", async (status, text) => {
    ask.mockImplementation(async () => Response.json({ error: "x" }, { status }));
    await show();
    expect(host.querySelector('[role="alert"]')!.textContent).toBe(text);
  });
});
