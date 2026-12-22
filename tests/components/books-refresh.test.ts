// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ router: { refresh: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => h.router }));
vi.mock("@/app/(app)/financials/books/actions", () => ({}));
vi.mock("@/app/(app)/financials/books/overview-actions", () => ({}));

import { BooksClient } from "@/app/(app)/financials/books/books-client";
import type { OverviewReads } from "@/components/practice-finance/api";
import { syntheticStudio } from "@/preview/financials/synthetic";
import { syntheticReads } from "@/preview/financials/synthetic-overview";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { data, visits } = syntheticStudio({ multi: false, taxKnown: true });
const freshReads = () => syntheticReads(data, visits, false).reads;
let root: Root;
let host: HTMLElement;
const show = (reads: OverviewReads) => act(async () => { root.render(createElement(BooksClient, { data, reads, studioId: "demo" })); });
const mount = async (reads: OverviewReads) => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); await show(reads); };
const leave = () => { act(() => root.unmount()); host.remove(); };
const tab = (name: string) => act(async () => { [...host.querySelectorAll('nav[aria-label="Books sections"] button')].find((b) => b.textContent === name)!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });

beforeEach(() => { h.router.refresh.mockReset(); vi.useFakeTimers({ now: new Date("2026-12-18T18:00:00Z"), toFake: ["Date"] }); });
afterEach(() => { leave(); vi.useRealTimers(); });

it("coming back to Overview from another section reads the figures again", async () => {
  await mount(freshReads());
  await tab("Profitability");
  vi.setSystemTime(new Date("2026-12-18T18:01:00Z"));
  await tab("Budgets");
  expect(h.router.refresh).not.toHaveBeenCalled();
  await tab("Overview");
  expect(h.router.refresh).toHaveBeenCalledTimes(1);
  await tab("Overview");
  expect(h.router.refresh).toHaveBeenCalledTimes(1);
});

it("quick taps right after the figures arrived do not read them again", async () => {
  await mount(freshReads());
  await tab("Profitability");
  await tab("Overview");
  expect(h.router.refresh).not.toHaveBeenCalled();
});

it("a page brought back by the Back button reads its figures again, and a page just loaded does not", async () => {
  const before = freshReads();
  await mount(before);
  expect(h.router.refresh).not.toHaveBeenCalled();
  leave();
  await mount(before);
  expect(h.router.refresh).toHaveBeenCalledTimes(1);
  await show(freshReads());
  leave();
  await mount(freshReads());
  expect(h.router.refresh).toHaveBeenCalledTimes(1);
});
