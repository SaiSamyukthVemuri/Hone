// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CalendarAutoRefresh } from "@/app/(app)/calendar/CalendarAutoRefresh";
import { NotificationsProvider, useNotificationsLive } from "@/app/(app)/NotificationsProvider";
import { PROBE_TIMEOUT_MS, probeBackoffMs } from "@/lib/calendar/change-poller";
import { SUMMARY_TIMEOUT_MS, summaryBackoffMs } from "@/lib/notifications/live-poller";

const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/app/(app)/NotificationToast", () => ({ NotificationToast: () => null }));

const viewer = "0123456789abcdef";
const calendar = createElement(CalendarAutoRefresh, {
  probe: { view: "day", anchor: "2026-12-01", fingerprint: "a".repeat(32) },
});

function Counter() {
  const live = useNotificationsLive()!;
  return createElement("button", { onClick: live.sync }, live.unread);
}

function notifications(renderRevision: number) {
  const props = { viewer, initialPersistedUnread: 1, computedUnread: 0, renderRevision, children: createElement(Counter) };
  return createElement(NotificationsProvider, props);
}

type Read = { signal: AbortSignal; answer: (body: unknown) => void; rejectAbort: () => void };
const reads: Read[] = [];
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  vi.stubGlobal("fetch", (_url: string, { signal }: { signal: AbortSignal }) =>
    new Promise<Response>((resolve, reject) => {
      const rejectAbort = () => reject(new DOMException("Aborted", "AbortError"));
      // The test settles the first request only after its replacement has started.
      if (reads.length > 0) signal.addEventListener("abort", rejectAbort);
      reads.push({ signal, answer: (body) => resolve(Response.json(body)), rejectAbort });
    }));
  host = document.createElement("div");
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  reads.length = 0;
  router.refresh.mockClear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  sessionStorage.clear();
});

function hideAndReturn() {
  const visibility = vi.spyOn(document, "visibilityState", "get");
  visibility.mockReturnValue("hidden");
  document.dispatchEvent(new Event("visibilitychange"));
  visibility.mockReturnValue("visible");
  document.dispatchEvent(new Event("visibilitychange"));
}

const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

async function expectTimeoutAndRetry(timeout: number, backoff: number) {
  expect(reads).toHaveLength(2);
  expect(reads[0].signal.aborted).toBe(true);
  await advance(timeout - 1);
  expect(reads[1].signal.aborted).toBe(false);
  await advance(1);
  expect(reads[1].signal.aborted).toBe(true);
  await advance(backoff - 1);
  expect(reads).toHaveLength(2);
  await advance(1);
  expect(reads).toHaveLength(3);
}

it.each(["rejects", "answers"])("the calendar times out and retries after a hidden probe %s late", async (outcome) => {
  act(() => root.render(calendar));
  window.dispatchEvent(new Event("focus"));
  hideAndReturn();
  if (outcome === "rejects") reads[0].rejectAbort();
  else reads[0].answer({ fingerprint: "b".repeat(32) });

  await expectTimeoutAndRetry(PROBE_TIMEOUT_MS, probeBackoffMs(1));
  expect(router.refresh).not.toHaveBeenCalled();
  await act(async () => reads[2].answer({ fingerprint: "b".repeat(32) }));
  expect(router.refresh).toHaveBeenCalledTimes(1);
});

it.each(["tab return", "new baseline and sync"])("the summary retries after %s beats the old abort rejection", async (restart) => {
  act(() => root.render(notifications(1)));
  await advance(0);
  if (restart === "tab return") hideAndReturn();
  else {
    act(() => root.render(notifications(2)));
    host.querySelector("button")!.click();
  }
  reads[0].rejectAbort();

  await expectTimeoutAndRetry(SUMMARY_TIMEOUT_MS, summaryBackoffMs(1));
  expect(host.textContent).toBe("1");
  await act(async () => reads[2].answer({ viewer, unread: 4, ids: [], fresh: [] }));
  expect(host.textContent).toBe("4");
});

it.each([calendar, notifications(1)])("unmount cancels the replacement and prevents later retries %#", async (component) => {
  act(() => root.render(component));
  window.dispatchEvent(new Event("focus"));
  hideAndReturn();
  expect(reads).toHaveLength(2);
  expect(reads[1].signal.aborted).toBe(false);
  act(() => root.unmount());
  expect(reads[1].signal.aborted).toBe(true);
  reads[0].rejectAbort();
  window.dispatchEvent(new Event("focus"));
  await advance(120_000);
  expect(reads).toHaveLength(2);
  expect(vi.getTimerCount()).toBe(0);
});
