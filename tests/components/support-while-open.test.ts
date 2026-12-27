// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
import { WhileOpen } from "@/app/admin/studios/[id]/support/[session]/[part]/while-open";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const answer = (open: boolean | null, status = 200) => ({ ok: status === 200, status, json: async () => ({ open }) });
const fetched = vi.fn();
let box: HTMLElement, root: Root;
const show = (minutes = 30) => act(async () => root.render(createElement(WhileOpen, { at: new Date(Date.now() + minutes * 60_000).toISOString(), ask: "/ask", to: "/list" } as Parameters<typeof WhileOpen>[0], "Example Person")));
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", fetched.mockReset().mockResolvedValue(answer(true)));
  router.replace.mockReset();
  box = document.createElement("div");
  root = createRoot(box);
});
afterEach(() => { act(() => root.unmount()); vi.useRealTimers(); vi.unstubAllGlobals(); });

it("takes the part off the screen within seconds after Stop", async () => {
  await show();
  await pass(30_000);
  expect(box.textContent).toBe("Example Person");
  fetched.mockResolvedValue(answer(false));
  await pass(10_000);
  expect(box.textContent).toBe("This access is over.");
  expect(router.replace).toHaveBeenCalledWith("/list");
});

it("takes it off at the end time without asking", async () => {
  await show(1 / 12);
  fetched.mockReturnValue(new Promise(() => undefined));
  await pass(5_000);
  expect(box.textContent).toBe("This access is over.");
});

it("asks at once when the page comes back, and when the tab is looked at again", async () => {
  await show();
  expect(fetched).toHaveBeenCalledTimes(1);
  fetched.mockResolvedValue(answer(false));
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(box.textContent).toBe("This access is over.");
});

it("one lost answer keeps the part, two in a row hide it", async () => {
  await show();
  fetched.mockRejectedValue(new Error("offline"));
  await pass(10_000);
  expect(box.textContent).toBe("Example Person");
  await pass(10_000);
  expect(box.textContent).toContain("Hone could not check");
  expect(router.replace).not.toHaveBeenCalled();
});

it("somebody who is no longer an operator loses it at the next check", async () => {
  await show();
  fetched.mockResolvedValue(answer(null, 404));
  await pass(10_000);
  expect(box.textContent).toBe("This access is over.");
});
