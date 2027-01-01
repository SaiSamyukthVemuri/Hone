// @vitest-environment jsdom
import { Suspense, act, createElement, use, type ReactNode } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("next/navigation", () => ({ usePathname: () => "/dashboard", useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/app/(app)/notifications/actions", () => ({ markAllNotificationsAsReadAction: vi.fn(), markNotificationReadAction: vi.fn() }));
import { NotificationsBell } from "@/app/(app)/NotificationsBell";
import { NotificationsProvider } from "@/app/(app)/NotificationsProvider";

const ID = "00000000-0000-4000-8000-000000000001";
const never = new Promise<never>(() => {});
let drawn = 0;
function Section(): ReactNode {
  drawn++;
  return use(never);
}
const tree = () => createElement(NotificationsProvider, {
  viewer: "0123456789abcdef", initialPersistedUnread: 0, computedUnread: 0, renderRevision: 1,
  children: [createElement(NotificationsBell, { key: "bell", unread: 0 }), createElement("main", { key: "page" }, createElement(Suspense, { fallback: createElement("p", null, "placeholder") }, createElement(Section)))],
});
// Constraint: "$?" is React's mark for a section the server is still sending; the string renderer can only write "$!".
const shell = () => renderToString(tree()).replace(/<!--\$!--><template[^>]*>/, '<!--$?--><template id="B:0">');
let root: Root | undefined;
afterEach(() => { act(() => root?.unmount()); vi.unstubAllGlobals(); Reflect.deleteProperty(document, "readyState"); });

it("the first answer with unread ones leaves a page section that is still loading alone", async () => {
  Object.defineProperty(document, "readyState", { value: "loading", configurable: true });
  const host = document.body.appendChild(document.createElement("div"));
  host.innerHTML = shell();
  expect(host.innerHTML, "the server is still sending this section").toContain("<!--$?-->");
  vi.stubGlobal("fetch", async () => Response.json({ unread: 1, ids: [ID], viewer: "0123456789abcdef", fresh: [] }));
  const placeholder = host.querySelector("p");
  drawn = 0;
  await act(async () => { root = hydrateRoot(host, tree()); });
  await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  expect(host.querySelector('[data-testid="nav-notifications"]')!.getAttribute("aria-label")).toBe("Notifications, 1 unread");
  expect(drawn).toBe(0);
  expect(host.querySelector("p")).toBe(placeholder);
});
