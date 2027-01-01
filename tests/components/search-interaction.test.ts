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
vi.mock("next/link", () => ({
  default: ({ children, prefetch, ...rest }: { children: ReactNode; prefetch?: boolean | null }) =>
    createElement("a", { ...rest, "data-prefetch": prefetch ?? "auto" }, children),
}));

const shortcuts = [{ id: "page:settings", href: "/settings", title: "Settings", type: "page" as const }];
const input = () => page().querySelector<HTMLInputElement>('input[type="search"]')!;
const links = () => Array.from(page().querySelectorAll("a"), (a) => [a.getAttribute("href"), a.dataset.prefetch]);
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

it("keeps automatic prefetch for the first displayed match and typed pages only", async () => {
  search.mockResolvedValueOnce({
    ok: true,
    results: [
      { id: "visit", type: "appointment", href: "/calendar/visit", title: "Visit" },
      { id: "one", type: "client", href: "/clients/one", title: "One" },
      { id: "two", type: "client", href: "/clients/two", title: "Two" },
      ...shortcuts,
    ],
  });
  await startAfter(createElement(GlobalSearch, { variant: "desktop", role: "practitioner", shortcuts }));
  act(() => input().focus());
  expect(links()).toEqual([["/settings", "false"]]);
  await type("s");
  expect(links()).toEqual([["/settings", "false"]]);
  await type("se");
  expect(links()).toEqual([
    ["/clients/one", "auto"],
    ["/clients/two", "false"],
    ["/calendar/visit", "false"],
    ["/settings", "auto"],
  ]);
  await type("");
  expect(links()).toEqual([["/settings", "false"]]);
});

it("keeps the first non-client match eligible when there are no shortcuts or clients", async () => {
  search.mockResolvedValueOnce({
    ok: true,
    results: [
      { id: "lot", type: "record", href: "/records?lot=12", title: "Lot 12" },
      { id: "session", type: "memory", href: "/clients/one/sessions/12", title: "Session 12" },
    ],
  });
  await startAfter(createElement(GlobalSearch, { variant: "mobile", role: "practitioner", shortcuts: [] }));
  act(() => page().querySelector("button")!.click());
  expect(links()).toEqual([]);
  await type("12");
  expect(links()).toEqual([
    ["/clients/one/sessions/12", "auto"],
    ["/records?lot=12", "false"],
  ]);
});

it("asks at once, one search at a time, and only for the latest text", async () => {
  await startAfter(createElement(GlobalSearch, { variant: "mobile", role: "practitioner", shortcuts }));
  act(() => page().querySelector("button")!.click());
  expect(page().querySelector("a")).not.toBeNull();
  let finish!: (value: Answer) => void;
  search.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  await type("ca");
  expect(search.mock.calls.map(([q]) => q)).toEqual(["ca"]);
  expect(page().querySelector("a")).toBeNull();
  expect(page().textContent).toContain("Searching");
  await type("cal");
  await type("calen");
  await type("calendar");
  await advance(2000);
  expect(search).toHaveBeenCalledOnce();
  search.mockResolvedValueOnce(answer("Calendar"));
  await act(async () => finish(answer("Old match")));
  expect(search.mock.calls.map(([q]) => q)).toEqual(["ca", "calendar"]);
  expect(page().querySelector("a")?.textContent).toContain("Calendar");
  expect(page().textContent).not.toContain("Old match");
});

it("waits for a short pause in typing after the first text", async () => {
  await startAfter(createElement(GlobalSearch, { variant: "desktop", role: "practitioner", shortcuts }));
  act(() => input().focus());
  const asked = () => search.mock.calls.map(([q]) => q);
  await type("ca");
  expect(asked()).toEqual(["ca"]);
  for (const text of ["cal", "cale", "calen"]) {
    await type(text);
    await advance(100);
  }
  expect(asked()).toEqual(["ca"]);
  await advance(50);
  expect(asked()).toEqual(["ca", "calen"]);
});

it("shows an answer it already has at once, until the search is closed", async () => {
  await startAfter(createElement(GlobalSearch, { variant: "desktop", role: "practitioner", shortcuts }));
  act(() => input().focus());
  search.mockResolvedValueOnce(answer("Calendar")).mockResolvedValueOnce(answer("Calendar colours"));
  await type("cal");
  await type("cale");
  await advance(150);
  await type("cal");
  expect(page().querySelector("a")?.textContent).toBe("Calendar");
  expect(search).toHaveBeenCalledTimes(2);
  act(() => input().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  await advance(300);
  search.mockResolvedValueOnce(answer("Calendar today"));
  act(() => input().click());
  await advance(0);
  expect(page().querySelector("a")?.textContent).toBe("Calendar today");
});

it("asks nothing more after the search is closed", async () => {
  await startAfter(createElement(GlobalSearch, { variant: "desktop", role: "practitioner", shortcuts }));
  act(() => input().focus());
  let finish!: (value: Answer) => void;
  search.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  await type("cal");
  await type("calendar");
  act(() => input().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  await act(async () => finish(answer("Old match")));
  await advance(500);
  expect(search).toHaveBeenCalledOnce();
});

it("asks again when the same text is typed again after a failed search", async () => {
  await startAfter(createElement(GlobalSearch, { variant: "desktop", role: "practitioner", shortcuts }));
  act(() => input().focus());
  search.mockResolvedValueOnce({ ok: false });
  await type("cal");
  expect(page().querySelector('[role="alert"]')).not.toBeNull();
  await type("cale");
  search.mockResolvedValueOnce(answer("Calendar"));
  await type("cal");
  await advance(150);
  expect(page().querySelector("a")?.textContent).toBe("Calendar");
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

it.each([false, true])("clearing starts a fresh search even for the same text (pending %s)", async (pending) => {
  await startAfter(createElement(GlobalSearch, { variant: "desktop", role: "practitioner", shortcuts }));
  act(() => input().focus());
  let finish!: (value: Answer) => void;
  if (pending) search.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  else search.mockResolvedValueOnce(answer("Earlier match"));
  await type("client");
  if (!pending) expect(page().textContent).toContain("Earlier match");
  await type("");
  search.mockResolvedValueOnce({ ok: false });
  await type("client");
  if (pending) await act(async () => finish(answer("Earlier match")));
  expect(search).toHaveBeenCalledTimes(2);
  expect(page().textContent).not.toContain("Earlier match");
  expect(page().querySelector('[role="alert"]')?.textContent).toContain("Search could not be loaded.");
});
