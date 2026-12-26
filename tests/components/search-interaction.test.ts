// @vitest-environment jsdom
import { act, createElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GlobalSearch } from "@/app/(app)/GlobalSearch";
import { leavePage, page, startAfter } from "@/tests/helpers/slow-page";
import type { SearchResult } from "@/lib/search/global-search";

type Answer = { ok: false } | { ok: true; results: SearchResult[]; clientsTruncated?: true; referenceTruncated?: true };
const answer = (title: string): Answer => ({ ok: true, results: [{ id: title, href: "/settings", title, type: "page" }] });
const search = vi.hoisted(() => vi.fn<(query: string) => Promise<Answer>>());
vi.mock("@/app/(app)/global-search-actions", () => ({ globalSearchAction: search }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("next/link", () => ({ default: ({ children, ...rest }: { children: ReactNode }) => createElement("a", rest, children) }));

const shortcuts = [{ id: "page:settings", href: "/settings", title: "Settings", type: "page" as const }];
const input = () => page().querySelector<HTMLInputElement>('input[type="search"]')!;
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const type = (value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), value);
  input().dispatchEvent(new Event("input", { bubbles: true }));
});
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  search.mockReset().mockResolvedValue(answer("Settings"));
});
afterEach(async () => {
  await leavePage();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("shows shortcuts on the first frame without asking the server, and a focused search reopens after Escape", async () => {
  await startAfter(createElement(GlobalSearch, { variant: "desktop", role: "practitioner", shortcuts }));
  act(() => input().focus());
  expect(page().querySelector("a")?.textContent).toContain("Settings");
  await type("s");
  await advance(500);
  act(() => input().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  await advance(300);
  expect(page().querySelector("a")).toBeNull();
  expect(document.activeElement).toBe(input());
  act(() => input().click());
  expect(page().querySelector("a")?.textContent).toContain("Settings");
  expect(search).not.toHaveBeenCalled();
});

it("removes stale links as soon as typing resumes and ignores an older response", async () => {
  await startAfter(createElement(GlobalSearch, { variant: "mobile", role: "practitioner", shortcuts }));
  act(() => page().querySelector("button")!.click());
  await advance(350);
  expect(page().querySelector("a")).not.toBeNull();
  let finish!: (value: Answer) => void;
  search.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  await type("ca");
  expect(page().querySelector("a")).toBeNull();
  expect(page().textContent).toContain("Searching");
  await advance(350);
  await type("cal");
  await type("calendar");
  search.mockResolvedValueOnce(answer("Calendar"));
  await advance(350);
  expect(search.mock.calls.map(([q]) => q)).toEqual(["ca", "calendar"]);
  await act(async () => finish(answer("Old match")));
  expect(page().querySelector("a")?.textContent).toContain("Calendar");
  expect(page().textContent).not.toContain("Old match");
});

it.each(["refusal", "exception"])("a search %s shows an alert instead of an empty result", async (failure) => {
  if (failure === "refusal") search.mockResolvedValueOnce({ ok: false });
  else search.mockRejectedValueOnce(new Error("unavailable"));
  await startAfter(createElement(GlobalSearch, { variant: "desktop", role: "practitioner", shortcuts }));
  act(() => input().focus());
  await type("calendar");
  await advance(350);
  expect(page().querySelector('[role="alert"]')?.textContent).toContain("Search could not be loaded.");
  expect(page().textContent).not.toContain("No results found.");
});

it("explains incomplete client and reference searches even when there are no matches", async () => {
  search.mockResolvedValueOnce({ ok: true, results: [], clientsTruncated: true, referenceTruncated: true });
  await startAfter(createElement(GlobalSearch, { variant: "desktop", role: "practitioner", shortcuts }));
  act(() => input().focus());
  await type("calendar");
  await advance(350);
  expect(page().textContent).toContain("Showing the first client matches.");
  expect(page().textContent).toContain("This appointment reference was not searched in full.");
  expect(page().textContent).not.toContain("No results found.");
  search.mockResolvedValueOnce({ ok: true, results: [] });
  await type("new query");
  await advance(350);
  expect(page().textContent).toContain("No results found.");
  expect(page().textContent).not.toContain("Showing the first client matches.");
});
