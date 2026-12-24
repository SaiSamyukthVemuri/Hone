// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const h = vi.hoisted(() => ({ path: "/clients", markAll: vi.fn(async () => ({ ok: true, updated: 1 }) as { ok: boolean; updated?: number }), save: vi.fn(async () => ({ ok: true })) }));
vi.mock("next/navigation", () => ({ usePathname: () => h.path, useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/app/(app)/notifications/actions", () => ({ markAllNotificationsAsReadAction: h.markAll, markNotificationReadAction: vi.fn(async () => ({ ok: true, updated: 0 })) }));
import { NotificationsBell } from "@/app/(app)/NotificationsBell";
import { SoundsProvider } from "@/components/sounds/sounds-provider";
import { defaultSoundPreferences } from "@/lib/sounds/preferences";

const items = [
  { id: "1", title: "Newest", body: "Synthetic", href: "/calendar/1", created_at: "2026-12-24T02:00:00Z", unread: true },
  { id: "2", title: "Older", body: null, href: null, created_at: "2026-12-23T02:00:00Z", unread: false },
];
let host: HTMLElement;
let root: Root;
const answer = vi.fn();
const chosen = { ...defaultSoundPreferences(), on: true, volume: 60 };
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const bell = () => host.querySelector<HTMLButtonElement>('[data-testid="nav-notifications"]')!;
const panel = () => host.querySelector<HTMLElement>('[data-presence="open"] [role="dialog"]');
const button = (name: string) => [...host.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent) === name);
const render = () => act(() => root.render(createElement(SoundsProvider, { viewer: "v", initial: chosen, saveAction: h.save, children: createElement(NotificationsBell, { unread: 1 }) })));
async function open() {
  await act(async () => bell().click());
  await flush();
}

beforeEach(() => {
  h.path = "/clients";
  h.markAll.mockClear();
  h.save.mockClear();
  answer.mockReset().mockImplementation(async () => new Response(JSON.stringify({ items })));
  vi.stubGlobal("fetch", answer);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  render();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("opens with the newest first, moves focus in, and marks nothing read", async () => {
  expect(answer).not.toHaveBeenCalled();
  await open();
  expect(bell().getAttribute("aria-expanded")).toBe("true");
  expect(document.activeElement).toBe(panel());
  expect([...panel()!.querySelectorAll("li")].map((li) => li.textContent)).toEqual([expect.stringMatching(/^Unread\. Newest/), expect.stringMatching(/^Older/)]);
  expect([...panel()!.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual(["/calendar/1", "/notifications", "/settings/sounds"]);
  expect(h.markAll).not.toHaveBeenCalled();
});

it("Escape closes it and returns focus to the bell", async () => {
  await open();
  act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
  expect(panel()).toBeNull();
  expect(document.activeElement).toBe(bell());
});

it("a press outside, a second press on the bell, and a new page each close it", async () => {
  await open();
  act(() => { document.body.dispatchEvent(new Event("pointerdown", { bubbles: true })); });
  expect(panel()).toBeNull();
  await open();
  await act(async () => bell().click());
  expect(panel()).toBeNull();
  await open();
  h.path = "/calendar";
  render();
  expect(panel()).toBeNull();
});

it("mutes and enables with one press, keeping the volume and every choice", async () => {
  await open();
  await act(async () => button("Mute sounds")!.click());
  expect(h.save).toHaveBeenLastCalledWith("v", { ...chosen, on: false });
  await act(async () => button("Enable sounds")!.click());
  expect(h.save).toHaveBeenLastCalledWith("v", chosen);
  expect(panel()).not.toBeNull();
  expect(bell().getAttribute("aria-label")).toBe("Notifications, 1 unread");
});

it("marks all as read only when asked, and says so when it fails", async () => {
  await open();
  h.markAll.mockResolvedValueOnce({ ok: false });
  await act(async () => button("Mark all as read")!.click());
  await flush();
  expect(h.markAll).toHaveBeenCalledTimes(1);
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("Not marked as read. Try again.");
});

it("shows everything as read after marking, also when the bell had not counted the newest one", async () => {
  await open();
  expect(panel()!.textContent).toContain("Unread. ");
  answer.mockImplementation(async () => new Response(JSON.stringify({ items: items.map((n) => ({ ...n, unread: false })) })));
  await act(async () => button("Mark all as read")!.click());
  await flush();
  expect(panel()!.textContent).toContain("Newest");
  expect(panel()!.textContent).not.toContain("Unread. ");
});

it("a failed load says so and can be tried again; it is never shown as empty", async () => {
  answer.mockImplementationOnce(async () => new Response("{}", { status: 500 }));
  await open();
  expect(panel()!.textContent).toContain("Notifications did not load.");
  expect(panel()!.textContent).not.toContain("No notifications yet.");
  await act(async () => button("Try again")!.click());
  await flush();
  expect(panel()!.textContent).toContain("Newest");
});
