// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
type Saved = { ok: boolean; updated?: number };
const h = vi.hoisted(() => ({
  path: "/clients",
  refresh: vi.fn(),
  markAll: vi.fn(async (_newest: string) => ({ ok: true, updated: 1 }) as Saved),
  markOne: vi.fn(async (_id: string) => ({ ok: true, updated: 1 }) as Saved),
  save: vi.fn(async () => ({ ok: true })),
}));
vi.mock("next/navigation", () => ({ usePathname: () => h.path, useRouter: () => ({ refresh: h.refresh }) }));
vi.mock("@/app/(app)/notifications/actions", () => ({ markAllNotificationsAsReadAction: h.markAll, markNotificationReadAction: h.markOne }));
import { NotificationsBell } from "@/app/(app)/NotificationsBell";
import { NotificationsProvider } from "@/app/(app)/NotificationsProvider";
import { HistoryRow } from "@/app/(app)/notifications/HistoryRow";
import { SoundsProvider } from "@/components/sounds/sounds-provider";
import { onFreshNotifications } from "@/lib/sounds/fresh-notifications";
import { defaultSoundPreferences } from "@/lib/sounds/preferences";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const VIEWER = "0123456789abcdef";
type Item = { id: string; title: string; body: string | null; created_at: string };
let unread: Item[];
let alerts: { id: string; text: string; href: string }[] | null;
let overdue: number;
let feedDown: boolean;
let refusal: number;
document.addEventListener("click", (e) => e.preventDefault());
let host: HTMLElement;
let root: Root;
const asked: string[] = [];
const chosen = { ...defaultSoundPreferences(), on: true, volume: 60 };
const flush = () => act(async () => { for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0)); });
const bell = (at = host) => at.querySelector<HTMLButtonElement>('[data-testid="nav-notifications"]')!;
const panel = (at = host) => at.querySelector<HTMLElement>('[data-presence="open"] [role="dialog"]');
const count = (at = host) => bell(at).getAttribute("aria-label");
const button = (name: string, at = host) => [...at.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent) === name);
const row = (title: string, at = host) => [...panel(at)!.querySelectorAll<HTMLAnchorElement>('a[href^="/notifications/"]')].find((a) => a.textContent!.includes(title));
const titles = (at = host) => [...panel(at)!.querySelectorAll('a[href^="/notifications/"]')].map((a) => a.textContent!.match(/Newest|Older|Later/)![0]);
const history = { id: id(1), title: "Newest", body: null, created_at: "2026-12-24T02:00:00Z", read_at: null };
const tab = (withHistory = false) => {
  const sounds = {
    viewer: "v", initial: chosen, saveAction: h.save,
    children: [
      createElement(NotificationsBell, { key: "b", unread: 2 }),
      withHistory ? createElement("ul", { key: "h" }, createElement(HistoryRow, { notification: history })) : null,
    ],
  };
  const notifications = {
    viewer: VIEWER, initialPersistedUnread: 2, computedUnread: overdue, renderRevision: 1,
    children: createElement(SoundsProvider, sounds),
  };
  return createElement(NotificationsProvider, notifications);
};
const render = (withHistory = false) => act(() => root.render(tab(withHistory)));
async function open(at = host) {
  await act(async () => bell(at).click());
  await flush();
}
const press = async (target: Element, init: MouseEventInit = {}) => {
  await act(async () => { target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...init })); });
};
const savedRead = (...ids: string[]) => { unread = unread.filter((n) => !ids.includes(n.id)); };

beforeEach(async () => {
  h.path = "/clients";
  for (const f of [h.markAll, h.markOne, h.save, h.refresh]) f.mockClear();
  h.markOne.mockReset().mockImplementation(async (one) => { savedRead(one); return { ok: true, updated: 1 }; });
  h.markAll.mockReset().mockImplementation(async () => { unread = []; return { ok: true, updated: 2 }; });
  unread = [
    { id: id(1), title: "Newest", body: "Synthetic", created_at: "2026-12-24T02:00:00Z" },
    { id: id(2), title: "Older", body: null, created_at: "2026-12-23T02:00:00Z" },
  ];
  alerts = [];
  overdue = 0;
  feedDown = false;
  refusal = 0;
  asked.length = 0;
  vi.stubGlobal("fetch", async (url: string) => {
    asked.push(url);
    if (url.endsWith("/summary")) return new Response(JSON.stringify({ unread: unread.length, ids: unread.map((n) => n.id), viewer: VIEWER, fresh: [] }));
    if (refusal) return new Response("{}", { status: refusal });
    return feedDown ? new Response("{}", { status: 500 }) : new Response(JSON.stringify({ items: unread, alerts }));
  });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  render();
  await flush();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("opens with the unread ones, newest first, moves focus in, and marks nothing read", async () => {
  expect(asked.some((u) => u.endsWith("/recent"))).toBe(false);
  await open();
  expect(bell().getAttribute("aria-expanded")).toBe("true");
  expect(document.activeElement).toBe(panel());
  expect(titles()).toEqual(["Newest", "Older"]);
  expect([...panel()!.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual([`/notifications/${id(1)}`, `/notifications/${id(2)}`, "/notifications", "/settings/sounds"]);
  expect(panel()!.querySelector("a button, a a, button a"), "no control inside another").toBeNull();
  expect(h.markAll).not.toHaveBeenCalled();
  expect(h.markOne).not.toHaveBeenCalled();
});

it("pressing a row marks only that one read, lowers the badge at once and closes the panel", async () => {
  await open();
  let saved!: (r: Saved) => void;
  h.markOne.mockImplementationOnce(() => new Promise((r) => { saved = r; }));
  await press(row("Older")!);
  expect(h.markOne.mock.calls).toEqual([[id(2)]]);
  expect(count(), "before the save has answered").toBe("Notifications, 1 unread");
  expect(panel()).toBeNull();
  savedRead(id(2));
  await act(async () => saved({ ok: true, updated: 1 }));
  await flush();
  await open();
  expect(titles()).toEqual(["Newest"]);
});

it("a press that opens a new tab marks it read and keeps the panel", async () => {
  await open();
  await press(row("Older")!, { ctrlKey: true });
  await flush();
  expect(h.markOne).toHaveBeenCalledWith(id(2));
  expect(titles()).toEqual(["Newest"]);
  act(() => { row("Newest")!.dispatchEvent(new MouseEvent("auxclick", { bubbles: true, button: 1 })); });
  await flush();
  expect(h.markOne).toHaveBeenLastCalledWith(id(1));
});

it("Mark as read on a row removes it without opening it; the last one leaves the caught-up line and every link", async () => {
  await open();
  await press(button("Mark as read: Newest")!);
  expect(titles()).toEqual(["Older"]);
  expect(count()).toBe("Notifications, 1 unread");
  expect(document.activeElement).toBe(panel());
  await flush();
  await press(button("Mark as read: Older")!);
  await flush();
  expect(count()).toBe("Notifications");
  expect(panel()!.textContent).toContain("You're all caught up.");
  expect(button("Mark all as read")).toBeUndefined();
  expect([...panel()!.querySelectorAll("a")].map((a) => a.textContent)).toEqual(["View all notifications", "Sound settings"]);
  expect(button("Mute sounds")).toBeDefined();
});

it("a failed save puts the row and the badge back, says so, and can be tried again", async () => {
  await open();
  for (const failure of [async () => ({ ok: false }), async () => { throw new Error("offline"); }]) {
    h.markOne.mockImplementationOnce(failure);
    await press(button("Mark as read: Newest")!);
    await flush();
    expect(titles()).toEqual(["Newest", "Older"]);
    expect(count()).toBe("Notifications, 2 unread");
    expect(panel()!.querySelector('[role="alert"]')?.textContent).toBe("Not marked as read. Try again.");
  }
  await press(button("Mark as read: Newest")!);
  await flush();
  expect(titles()).toEqual(["Older"]);
  expect(panel()!.querySelector('[role="alert"]')).toBeNull();
});

it("two at the same time end at the right number, also when one fails", async () => {
  await open();
  h.markOne.mockImplementationOnce(async () => ({ ok: false }));
  await act(async () => { button("Mark as read: Newest")!.click(); button("Mark as read: Older")!.click(); });
  await flush();
  expect(titles()).toEqual(["Newest"]);
  expect(count()).toBe("Notifications, 1 unread");
});

it("Mark all as read covers what is shown, up to the newest shown, and says so when it fails", async () => {
  await open();
  h.markAll.mockImplementationOnce(async () => ({ ok: false }));
  await press(button("Mark all as read")!);
  await flush();
  expect(titles()).toEqual(["Newest", "Older"]);
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("Not marked as read. Try again.");
  h.markAll.mockImplementationOnce(async () => { unread = [{ id: id(3), title: "Later", body: null, created_at: "2026-12-24T03:00:00Z" }]; return { ok: true, updated: 2 }; });
  await press(button("Mark all as read")!);
  expect(h.markAll).toHaveBeenLastCalledWith("2026-12-24T02:00:00Z");
  await flush();
  expect(titles(), "one that arrived meanwhile stays unread").toEqual(["Later"]);
  expect(count()).toBe("Notifications, 1 unread");
});

it("safety alerts stand apart, open their record, and stay when everything is read", async () => {
  alerts = [1, 2, 3, 4, 5].map((n) => ({ id: `d${n}`, text: `Jar ${n}: ${n} days overdue`, href: `/records?record=${n}` }));
  overdue = 5;
  render();
  await open();
  await press(button("Mark all as read")!);
  await flush();
  const safety = panel()!.querySelector('section[aria-label="Safety alerts"]')!;
  expect([...safety.querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
    ["Jar 1: 1 days overdue", "/records?record=1"], ["Jar 2: 2 days overdue", "/records?record=2"], ["Jar 3: 3 days overdue", "/records?record=3"],
    ["2 more disinfectant dates are overdue", "/notifications"],
  ]);
  expect(safety.querySelector("button"), "nothing marks an alert read").toBeNull();
  expect(count(), "the badge still counts them").toBe("Notifications, 5 unread");
});

it("safety alerts stay visible when they cannot be listed", async () => {
  alerts = null;
  overdue = 1;
  render();
  await open();
  expect(panel()!.textContent).toContain("1 disinfectant date is overdue");
  expect(panel()!.textContent).not.toContain("more");
});

it("another open tab follows, and nothing is announced as new", async () => {
  const heard = vi.fn();
  const off = onFreshNotifications(heard);
  const otherHost = document.body.appendChild(document.createElement("div"));
  const other = createRoot(otherHost);
  await act(async () => other.render(tab(true)));
  await flush();
  await open();
  await press(button("Mark as read: Newest")!);
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
  await flush();
  expect(count(otherHost)).toBe("Notifications, 1 unread");
  expect(otherHost.querySelector("ul")!.textContent, "the full page keeps the row, as read").toContain("Newest");
  expect(otherHost.querySelector("ul")!.textContent).not.toContain("Unread. ");
  expect(heard).not.toHaveBeenCalled();
  act(() => other.unmount());
  otherHost.remove();
  off();
});

const announce = () => act(async () => { window.dispatchEvent(new Event("focus")); await new Promise((r) => setTimeout(r, 20)); });
const later = { id: id(3), title: "Later", body: null, created_at: "2026-12-24T03:00:00Z" };

it("one read elsewhere while another arrives: the number stays, and the open panel still shows the new one", async () => {
  await open();
  unread = [later, unread[0]!];
  await announce();
  await flush();
  expect(count()).toBe("Notifications, 2 unread");
  expect(titles()).toEqual(["Later", "Newest"]);
});

it("the last one read in another tab while another arrives is not shown as caught up", async () => {
  unread = [unread[0]!];
  await announce();
  await open();
  expect(titles()).toEqual(["Newest"]);
  unread = [later];
  const other = new BroadcastChannel(`hone:notifications-read:${VIEWER}`);
  other.postMessage([id(1)]);
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
  await flush();
  other.close();
  expect(count()).toBe("Notifications, 1 unread");
  expect(titles()).toEqual(["Later"]);
  expect(panel()!.textContent).not.toContain("caught up");
});

it("a reload that fails while rows are shown is tried again by itself, so the list catches up", async () => {
  await open();
  feedDown = true;
  unread = [later, unread[0]!];
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await act(async () => { window.dispatchEvent(new Event("focus")); await vi.advanceTimersByTimeAsync(50); });
  expect(titles()).toEqual(["Newest", "Older"]);
  feedDown = false;
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  vi.useRealTimers();
  expect(titles()).toEqual(["Later", "Newest"]);
});

it.each([401, 403])("a panel that is refused with %i does not keep asking", async (status) => {
  refusal = status;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await act(async () => { bell().click(); await vi.advanceTimersByTimeAsync(50); });
  const times = () => asked.filter((u) => u.endsWith("/recent")).length;
  const before = times();
  await act(async () => { await vi.advanceTimersByTimeAsync(25_000); });
  vi.useRealTimers();
  expect(panel()!.textContent).toContain("Notifications did not load.");
  expect(times()).toBe(before);
});

it("the full page follows a read on another device, once, and is not reloaded for its own", async () => {
  h.path = "/notifications";
  render(true);
  await flush();
  h.refresh.mockClear();
  await press(button("Mark as read: Newest")!);
  await flush();
  expect(h.refresh).not.toHaveBeenCalled();
  unread = [];
  await announce();
  await flush();
  expect(h.refresh).toHaveBeenCalledTimes(1);
  await announce();
  expect(h.refresh).toHaveBeenCalledTimes(1);
});

it("the page itself is inside the provider, so its rows and Mark all reach the badge and the other tabs", () => {
  const layout = readFileSync("app/(app)/layout.tsx", "utf8");
  const page = layout.indexOf("<AppMain>{children}</AppMain>");
  expect(page).toBeGreaterThan(layout.indexOf("<NotificationsProvider"));
  expect(page).toBeLessThan(layout.indexOf("</NotificationsProvider>"));
});

it("the full page: mark as read without opening, a failure restores it, and a read row opens without a second save", async () => {
  render(true);
  const line = () => host.querySelector("ul li")!;
  h.markOne.mockImplementationOnce(async () => ({ ok: false }));
  await press(button("Mark as read: Newest")!);
  await flush();
  expect(line().textContent).toContain("Unread. ");
  expect(line().querySelector('[role="alert"]')).not.toBeNull();
  await press(button("Mark as read: Newest")!);
  await flush();
  expect(line().textContent).not.toContain("Unread. ");
  expect(document.activeElement).toBe(line().querySelector("a"));
  const saves = h.markOne.mock.calls.length;
  await press(line().querySelector("a")!);
  await flush();
  expect(h.markOne.mock.calls.length).toBe(saves);
  expect(count()).toBe("Notifications, 1 unread");
});

it("Escape closes it and returns focus to the bell", async () => {
  await open();
  act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
  expect(panel()).toBeNull();
  expect(document.activeElement).toBe(bell());
});

it("a press outside, a second press on the bell, going back, and following a link in it each close it", async () => {
  await open();
  act(() => { document.body.dispatchEvent(new Event("pointerdown", { bubbles: true })); });
  expect(panel()).toBeNull();
  await open();
  await act(async () => bell().click());
  expect(panel()).toBeNull();
  await open();
  act(() => { window.dispatchEvent(new Event("popstate")); });
  expect(panel()).toBeNull();
  await open();
  await act(async () => panel()!.querySelector<HTMLAnchorElement>('a[href="/notifications"]')!.click());
  expect(panel()).not.toBeNull();
  h.path = "/notifications";
  render();
  expect(panel()).toBeNull();
});

it("a page that lands late does not close the panel somebody has opened since", async () => {
  await open();
  await act(async () => panel()!.querySelector<HTMLAnchorElement>('a[href^="/notifications/"]')!.click());
  expect(panel()).toBeNull();
  await open();
  h.path = "/calendar/visit";
  render();
  expect(panel()).not.toBeNull();
});

it("mutes and enables with one press, keeping the volume and every choice", async () => {
  await open();
  await act(async () => button("Mute sounds")!.click());
  expect(h.save).toHaveBeenLastCalledWith("v", { ...chosen, on: false });
  await act(async () => button("Enable sounds")!.click());
  expect(h.save).toHaveBeenLastCalledWith("v", chosen);
  expect(panel()).not.toBeNull();
  expect(count()).toBe("Notifications, 2 unread");
});

it("a failed load says so and can be tried again; it is never shown as caught up", async () => {
  feedDown = true;
  await open();
  expect(panel()!.textContent).toContain("Notifications did not load.");
  expect(panel()!.textContent).not.toContain("caught up");
  feedDown = false;
  await act(async () => button("Try again")!.click());
  await flush();
  expect(panel()!.textContent).toContain("Newest");
});

it.each(["open", "post", "close"])("keeps a confirmed read if the browser cannot %s the tab channel", async fault => {
  act(() => root.unmount());
  vi.stubGlobal("BroadcastChannel", class {
    constructor() { if (fault === "open") throw new Error("unavailable"); }
    postMessage() { if (fault === "post") throw new Error("closed"); }
    close() { if (fault === "close") throw new Error("already closed"); }
  });
  root = createRoot(host);
  render(true);
  await flush();
  await press(button("Mark as read: Newest")!);
  await flush();
  expect(h.markOne).toHaveBeenCalledExactlyOnceWith(id(1));
  expect(count()).toBe("Notifications, 1 unread");
  expect(host.querySelector("ul li")?.textContent).not.toContain("Unread. ");
  expect(host.querySelector('ul li [role="alert"]')).toBeNull();
  await open();
  await act(async () => button("Mute sounds")!.click());
  expect(h.save).toHaveBeenLastCalledWith("v", { ...chosen, on: false });
  expect(button("Enable sounds")).toBeTruthy();
  expect(panel()!.textContent).not.toContain("Sound choice not saved");
  h.save.mockResolvedValueOnce({ ok: false });
  await act(async () => button("Enable sounds")!.click());
  expect(panel()!.textContent).toContain("Sound choice not saved");
});
