// @vitest-environment jsdom
import { act, createElement, Profiler, Suspense, use, type ComponentProps, type ReactNode } from "react";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NotificationsBell } from "@/app/(app)/NotificationsBell";
import { NotificationsProvider } from "@/app/(app)/NotificationsProvider";
import { HistoryRow } from "@/app/(app)/notifications/HistoryRow";
import { OpenNotificationLink } from "@/app/(app)/notifications/OpenNotificationLink";
import { StudioClockProvider } from "@/components/studio-clock";

const mark = vi.hoisted(() => vi.fn<(id: string) => Promise<{ ok: boolean }>>());
const dateCommits = vi.hoisted(() => vi.fn());
vi.mock("@/components/formatted-date-time", async (original) => {
  const { FormattedDateTime } = await original<typeof import("@/components/formatted-date-time")>();
  return {
    FormattedDateTime: (props: ComponentProps<typeof FormattedDateTime>) =>
      createElement(Profiler, { id: props.iso, onRender: dateCommits }, createElement(FormattedDateTime, props)),
  };
});
vi.mock("@/app/(app)/notifications/actions", () => ({ markNotificationReadAction: mark, markAllNotificationsAsReadAction: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => "/dashboard", useRouter: () => ({ refresh: vi.fn() }) }));

const viewer = "0123456789abcdef";
const first = "00000000-0000-4000-8000-000000000001";
const second = "00000000-0000-4000-8000-000000000002";
const time = "2026-12-24T10:00:00Z";
const row = (id: string, read_at: string | null = null) =>
  createElement(HistoryRow, { notification: { id, title: "Booking", body: "Updated", created_at: time, read_at } });
function page(children: ReactNode) {
  const props = { viewer, initialPersistedUnread: 2, computedUnread: 0, renderRevision: 1, children };
  return createElement(NotificationsProvider, props);
}
const history = (other: ReactNode) => page(createElement("main", null,
  createElement(NotificationsBell, { unread: 2 }),
  createElement("ul", null, row(first), other),
));
const summary = (...ids: string[]) => Response.json({ viewer, unread: ids.length, ids, fresh: [] });
let host: HTMLElement;
let root: Root;
const badge = () => host.querySelector("[data-testid=nav-notifications]")?.getAttribute("aria-label");
const press = () => act(async () => host.querySelector<HTMLButtonElement>("li button")!.click());

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(async () => summary()));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  mark.mockReset().mockResolvedValue({ ok: true });
  host = document.body.appendChild(document.createElement("div"));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("commits only the affected history row and link while the badge, rollback and retry update", async () => {
  const other = vi.fn();
  const pending = Promise.withResolvers<{ ok: boolean }>();
  vi.mocked(fetch).mockResolvedValueOnce(summary(first, second)).mockResolvedValueOnce(summary(second));
  mark.mockReturnValueOnce(pending.promise);
  root = createRoot(host);
  await act(async () => root.render(history(createElement(Profiler, { id: second, onRender: other }, row(second)))));
  const link = host.querySelector("li a");
  other.mockClear();
  await press();
  expect(document.activeElement).toBe(link);
  expect(host.querySelectorAll("li button")).toHaveLength(1);
  expect(badge()).toBe("Notifications, 1 unread");
  await act(async () => pending.resolve({ ok: false }));
  expect(host.querySelectorAll("li button")).toHaveLength(2);
  expect(badge()).toBe("Notifications, 2 unread");
  expect(host.querySelector("[role=alert]")?.textContent).toContain("Try again");
  await press();
  expect(mark.mock.calls).toEqual([[first], [first]]);
  expect(host.querySelector("[role=alert]")).toBeNull();
  expect(badge()).toBe("Notifications, 1 unread");
  expect(other).not.toHaveBeenCalled();
  await press();
  expect(other).toHaveBeenCalled();
  expect(mark).toHaveBeenLastCalledWith(second);
  expect(badge()).toBe("Notifications");
});

it("ignores a late summary and still shows arrivals on reconnect without undoing a read", async () => {
  const late = Promise.withResolvers<Response>();
  const arrival = "00000000-0000-4000-8000-000000000003";
  vi.mocked(fetch).mockReturnValueOnce(late.promise)
    .mockResolvedValueOnce(summary(second))
    .mockResolvedValueOnce(summary(arrival, second));
  root = createRoot(host);
  await act(async () => root.render(history(row(second))));
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(fetch).toHaveBeenCalledTimes(1);
  await press();
  await act(async () => late.resolve(summary(first, second)));
  expect(badge()).toBe("Notifications, 1 unread");
  await act(async () => { window.dispatchEvent(new Event("online")); });
  expect(badge()).toBe("Notifications, 2 unread");
  expect(host.querySelector("[data-testid=notification-toast]")?.textContent).toContain("1 new notification");
  expect(host.querySelector("li:first-child button")).toBeNull();
  expect(host.querySelector("li:last-child button")).not.toBeNull();
});

it("hydrates a suspended row with its original markup, then catches up to a read during hydration", async () => {
  const gate = Promise.withResolvers<void>();
  let waiting = false;
  function DeferredRow() {
    if (waiting) use(gate.promise);
    return row(first);
  }
  const link = { id: first, unread: true, children: "Open" };
  const tree = page(createElement("main", null,
    createElement(OpenNotificationLink, link),
    createElement("ul", null, createElement(Suspense, { fallback: null }, createElement(DeferredRow))),
  ));
  host.innerHTML = renderToString(tree);
  const original = host.querySelector("li a");
  const errors = vi.fn();
  waiting = true;
  await act(async () => { root = hydrateRoot(host, tree, { onRecoverableError: errors }); });
  const open = () => act(async () => {
    host.querySelector("a")!.dispatchEvent(new MouseEvent("auxclick", { bubbles: true, button: 1 }));
  });
  await open();
  expect(mark).toHaveBeenCalledWith(first);
  expect(host.querySelector("li button")).not.toBeNull();
  await act(async () => gate.resolve());
  expect(errors).not.toHaveBeenCalled();
  expect(host.querySelector("li a")).toBe(original);
  expect(host.querySelector("li button")).toBeNull();
  await open();
  expect(mark).toHaveBeenCalledTimes(1);
});

it("follows a replacement ID in place and respects the server's read timestamp", async () => {
  root = createRoot(host);
  const render = (id: string, readAt?: string) => act(async () => root.render(page(createElement("ul", null, row(id, readAt)))));
  await render(first);
  await press();
  await render(second, time);
  expect(host.querySelector("button")).toBeNull();
  await render(second);
  expect(host.querySelector("a")?.getAttribute("href")).toBe(`/notifications/${second}`);
  await press();
  expect(mark.mock.calls).toEqual([[first], [second]]);
});

it("can still mark an unread server row without a provider", async () => {
  root = createRoot(host);
  await act(async () => root.render(createElement("ul", null, row(first, time), row(second))));
  expect(host.querySelectorAll("button")).toHaveLength(1);
  await press();
  expect(mark.mock.calls).toEqual([[second]]);
});

it("skips unchanged row content on a fresh page and still updates every displayed field and the studio clock", async () => {
  root = createRoot(host);
  const item = { id: first, title: "Booking", body: "Updated", created_at: time, read_at: null };
  type Item = ComponentProps<typeof HistoryRow>["notification"];
  const render = (entry: Item, timeZone = "UTC") => {
    const children = createElement("ul", null, createElement(HistoryRow, { notification: { ...entry } }));
    const props = { clock: { timeZone, until: 0, offsets: [] }, children };
    return act(async () => root.render(page(createElement(StudioClockProvider, props))));
  };
  await render(item);
  const anchor = host.querySelector("a")!;
  dateCommits.mockClear();
  await render(item);
  expect(dateCommits).not.toHaveBeenCalled();

  const renamed = { ...item, title: "Moved" };
  await render(renamed);
  expect(anchor.textContent).toContain("Moved");
  expect(host.querySelector("button")?.getAttribute("aria-label")).toBe("Mark as read: Moved");
  const edited = { ...renamed, body: "New time" };
  await render(edited);
  expect(anchor.textContent).toContain("New time");
  expect(anchor.textContent).not.toContain("Updated");
  const original = anchor.textContent;
  const later = { ...edited, created_at: "2026-12-25T10:00:00Z" };
  await render(later);
  expect(dateCommits.mock.calls.some(([iso]) => iso === later.created_at)).toBe(true);
  expect(anchor.textContent).not.toBe(original);
  const utc = anchor.textContent;
  await render(later, "America/Toronto");
  expect(anchor.textContent).not.toBe(utc);
  await render({ ...later, read_at: time }, "America/Toronto");
  expect(host.querySelector("button")).toBeNull();
  expect(anchor.textContent).not.toContain("Unread.");
  await render(later);
  await render({ ...later, id: second });
  expect(host.querySelector("a")?.getAttribute("href")).toBe(`/notifications/${second}`);
  await press();
  expect(mark.mock.calls).toEqual([[second]]);
});

it("keeps overlapping saves, rollback and focus tied to their rows across refresh and paging", async () => {
  const pending = Promise.withResolvers<{ ok: boolean }>();
  mark.mockReturnValueOnce(pending.promise);
  vi.mocked(fetch).mockResolvedValueOnce(summary(first));
  root = createRoot(host);
  const render = (...ids: string[]) => {
    const rows = ids.map((id) => createElement(HistoryRow, {
      key: id, notification: { id, title: "Booking", body: null, created_at: time, read_at: null },
    }));
    return act(async () => root.render(page(createElement("ul", null, rows))));
  };
  await render(first, second);
  await press();
  await press();
  const focused = host.querySelector("li:last-child a");
  expect(document.activeElement).toBe(focused);
  await render(first, second);
  expect(document.activeElement).toBe(focused);
  expect(host.querySelectorAll("button")).toHaveLength(0);
  await act(async () => pending.resolve({ ok: false }));
  expect(host.querySelector("li:first-child [role=alert]")).not.toBeNull();
  expect(host.querySelector("li:last-child button")).toBeNull();
  await render(second);
  expect(host.querySelector("[role=alert]")).toBeNull();
  await render(second, first);
  expect(host.querySelector("li:first-child button")).toBeNull();
  await press();
  expect(mark.mock.calls).toEqual([[first], [second], [first]]);
});
