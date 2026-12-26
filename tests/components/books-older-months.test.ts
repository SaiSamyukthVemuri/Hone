// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ router: { refresh: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => h.router }));
vi.mock("@/app/(app)/financials/books/actions", () => ({}));
vi.mock("@/app/(app)/financials/books/overview-actions", () => ({}));
vi.mock("@/app/(app)/financials/books/rules-actions", () => ({}));

import { BooksClient } from "@/app/(app)/financials/books/books-client";
import type { PracticeFinanceData } from "@/lib/practice-finance/data";
import { ACTIVITY_LOADING, firstMonths, type OlderBooks } from "@/lib/practice-finance/older-books";
import { syntheticStudio } from "@/preview/financials/synthetic";
import { syntheticReads } from "@/preview/financials/synthetic-overview";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { data, visits } = syntheticStudio({ multi: false, taxKnown: true });
const reads = syntheticReads(data, visits, false).reads;
const first = new Set(firstMonths(data.todayLocal.slice(0, 7)));
const early = (m: string) => first.has(m.slice(0, 7));
const olderPart: OlderBooks = { revenue: { months: data.revenue.months.filter((m) => !early(m.month)), entries: data.revenue.entries.filter((e) => !early(e.date)) }, activity: data.activity };

function split() {
  let arrive!: (v: OlderBooks) => void;
  let fail!: (e: Error) => void;
  const settled = new Promise<OlderBooks>((r, no) => { arrive = r; fail = no; });
  // As the promise that Next streams to the browser: then() gives nothing back, so catch() gives nothing back either.
  const older = Object.assign(Object.create(Promise.prototype), { then: (ok: (v: OlderBooks) => void, no?: (e: Error) => void) => { void settled.then(ok, no); } }) as Promise<OlderBooks>;
  const part: PracticeFinanceData = { ...data, revenue: { months: data.revenue.months.filter((m) => early(m.month)), entries: data.revenue.entries.filter((e) => early(e.date)) }, activity: ACTIVITY_LOADING, loadingMonths: olderPart.revenue.months.map((m) => m.month), older };
  return { part, breakOff: () => act(async () => { fail(new Error("connection lost")); await settled.catch(() => {}); }), arrive: () => act(async () => { arrive(olderPart); await settled; }) };
}
let root: Root;
let host: HTMLElement;
const show = (d: PracticeFinanceData, studioId = "demo") => act(async () => { root.render(createElement(BooksClient, { data: d, reads, studioId })); });
const text = () => (host.textContent ?? "").replace(/\s+/g, " ");
const choose = (value: string) => act(async () => {
  const el = host.querySelector("#pf-period") as HTMLSelectElement;
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("change", { bubbles: true }));
});
const tab = (name: string) => act(async () => { [...host.querySelectorAll('nav[aria-label="Books sections"] button')].find((b) => b.textContent === name)!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
const whole = async () => { await show(data); const t = text(); act(() => root.unmount()); root = createRoot(host); return t; };

beforeEach(() => { vi.useFakeTimers({ now: new Date(data.todayLocal + "T18:00:00Z"), toFake: ["Date"] }); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); });

it("shows this month at once, says that the earlier months load, and ends as if all had come together", async () => {
  const all = await whole();
  const { part, arrive } = split();
  await show(part);
  expect(text()).toContain("The earlier months are still loading.");
  expect(text()).toContain("Net collected");
  expect(text()).not.toContain("isn't available");
  await arrive();
  expect(text()).toBe(all);
});

it("a longer period waits for its months in every section and shows no total before", async () => {
  const { part, arrive } = split();
  await show(part);
  await choose("this-year");
  for (const name of ["Overview", "Profitability", "Profit and loss"]) {
    await tab(name);
    expect(text()).toContain("Loading the earlier months.");
    expect(text()).not.toContain("isn't available");
    expect(text()).not.toContain("aren't available for all of these dates");
  }
  await arrive();
  expect(text()).not.toContain("Loading the earlier months.");
});

it("does not say that there is no comparison while the month to compare with is still loading", async () => {
  const { part, arrive } = split();
  await show(part);
  await choose("last-month");
  const tiles = () => text().slice(text().indexOf("Money in"), text().indexOf("Changes compare"));
  expect(tiles()).not.toContain("No comparison");
  expect(text()).not.toContain("There is no earlier period to compare with.");
  expect(text()).not.toContain("Not available");
  await arrive();
  expect(tiles()).toMatch(/Up|Down|No change/);
});

it("says that the months are not available when the connection breaks before they arrive", async () => {
  const { part, breakOff } = split();
  await show(part);
  await choose("this-year");
  await breakOff();
  expect(text()).not.toContain("Loading the earlier months.");
  expect(text()).toContain("isn't available");
});

it("after a refresh the months already shown stay until the new ones arrive", async () => {
  const one = split();
  await show(one.part);
  await one.arrive();
  await show(split().part);
  expect(text()).not.toContain("still loading");
});

it("another studio never sees the earlier months of the studio before", async () => {
  const one = split();
  await show(one.part);
  await one.arrive();
  await show(split().part, "another");
  expect(text()).toContain("The earlier months are still loading.");
});
