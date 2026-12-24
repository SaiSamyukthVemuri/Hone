// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/app/(app)/dashboard/actions", () => ({ signOut: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard",
  useRouter: () => ({ push: vi.fn(), prefetch: vi.fn() }),
}));
vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ complete: true }), { status: 200 }));

const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { AccountMenu } = await import("@/app/(app)/AccountMenu");
const { MobileMenu } = await import("@/app/(app)/MobileMenu");
const { SignOutFlightProvider } = await import("@/app/(app)/signout-flight");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => { document.body.innerHTML = ""; });

async function adminLinks(menu: "account" | "mobile", admin: boolean) {
  const props = { displayName: "Example Owner", studioName: "Example Studio", role: "owner", admin, canSwitchStudio: false };
  const host = document.body.appendChild(document.createElement("div"));
  act(() => createRoot(host).render(createElement(SignOutFlightProvider, null, menu === "account" ? createElement(AccountMenu, props) : createElement(MobileMenu, props))));
  await act(async () => { host.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click(); });
  expect(host.querySelector('a[href="/settings"]')).not.toBeNull();
  return [...host.querySelectorAll<HTMLAnchorElement>('a[href^="/admin"]')].map((a) => a.textContent);
}

describe.each(["account", "mobile"] as const)("the %s menu", (menu) => {
  it("shows Admin Console to a platform administrator", async () => {
    expect(await adminLinks(menu, true)).toEqual(["Admin Console"]);
  });
  it("shows no Admin link to a studio owner who is not one", async () => {
    expect(await adminLinks(menu, false)).toEqual([]);
  });
});
