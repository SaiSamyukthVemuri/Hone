// @vitest-environment jsdom
import { act, createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Every staff page names the studio it was opened for, also for a person with one studio.
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const session = vi.hoisted(() => ({ memberships: 1 }));

vi.mock("next/navigation", () => ({
  redirect: () => { throw new Error("redirect"); }, notFound: () => { throw new Error("notFound"); },
  useRouter: vi.fn(), usePathname: vi.fn(), useSearchParams: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({
    practitioner: { id: "owner", role: "owner", display_name: "Owner" }, studio: { id: "11111111-1111-4111-8111-111111111111", name: "Studio A", timezone: "America/Toronto" },
  }),
  getRequestAuthUser: async () => null,
  getRequestUserMetadata: async () => ({}),
  listActiveStudioMemberships: async () => Array.from({ length: session.memberships }, (_, i) => ({ id: String(i) })),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => { throw new Error("no database in this test"); } }));
vi.mock("@/lib/admin", () => ({ isAdmin: () => false }));
vi.mock("@/lib/settings/nav-registry", () => ({ showWaitlistInPrimaryNav: async () => false }));
vi.mock("@/app/(app)/page-studio-actions", () => ({ pageStudioStatusAction: vi.fn() }));
vi.mock("@/app/(auth)/no-access/actions", () => ({ switchStudioAction: vi.fn() }));
vi.mock("@/app/(app)/HeaderCluster", () => ({ HeaderCluster: () => null }));
vi.mock("@/app/(app)/SearchProvider", () => ({ SearchProvider: () => null }));

const { default: AppLayout } = await import("@/app/(app)/layout");
const { PageStudioGuard } = await import("@/components/page-studio-guard");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function guardIn(node: ReactNode): ReactElement<Record<string, unknown>> | null {
  if (Array.isArray(node)) return node.map(guardIn).find(Boolean) ?? null;
  if (!isValidElement<Record<string, unknown>>(node)) return null;
  return node.type === PageStudioGuard ? node : guardIn(node.props.children as ReactNode);
}

describe("the app shell", () => {
  it.each([[1, false], [2, true]])("with %i studio, names the page's studio on every save", async (memberships, checkOnReturn) => {
    session.memberships = memberships;
    const guard = guardIn(await AppLayout({ children: null }));
    expect(guard?.props).toMatchObject({ studioId: A, studioName: "Studio A", checkOnReturn });
  });
});

describe("a tab of a person with one studio", () => {
  const sent: Array<string | null> = [];
  const check = vi.fn<(studioId: string) => Promise<{ switched: boolean; studioName: string | null }>>(async () =>
    ({ switched: true, studioName: "Studio B" }));
  const channels: Array<{ onmessage: ((e: { data: unknown }) => void) | null }> = [];
  let host: HTMLElement;
  let root: Root;

  beforeEach(async () => {
    sent.length = channels.length = 0;
    check.mockClear();
    vi.stubGlobal("BroadcastChannel", class { onmessage = null; constructor() { channels.push(this); } postMessage() {} close() {} });
    window.fetch = (async (_input: unknown, init?: RequestInit) => {
      sent.push(new Headers(init?.headers).get("x-hone-page-studio"));
      return new Response(null, { status: 200 });
    }) as typeof fetch;
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    await act(async () => root.render(createElement(PageStudioGuard, { studioId: A, studioName: "Studio A", checkOnReturn: false, checkAction: check, switchBackAction: vi.fn() })));
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  it("stamps a save, asks nothing when the tab is opened again, and stops when another tab opens another studio", async () => {
    await window.fetch("/clients/new", { method: "POST", headers: { "Next-Action": "save" } });
    expect(sent).toEqual([A]);
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(check).not.toHaveBeenCalled();
    expect(host.textContent).toBe("");
    const beforeSwitch = Promise.withResolvers<{ switched: boolean; studioName: string | null }>();
    check.mockImplementationOnce(() => beforeSwitch.promise);
    await act(async () => { window.dispatchEvent(new Event("hone:page-studio-recheck")); });
    expect(check).toHaveBeenCalledExactlyOnceWith(A);
    await act(async () => { channels[0]!.onmessage!({ data: { studioId: B, studioName: "Studio B" } }); });
    expect(host.querySelector('[role="alertdialog"]')?.textContent).toContain("You switched to Studio B in another tab, so nothing was saved here.");
    await act(async () => { beforeSwitch.resolve({ switched: false, studioName: null }); });
    expect(host.querySelector('[role="alertdialog"]')?.textContent).toContain("You switched to Studio B in another tab, so nothing was saved here.");
    const beforeReturn = Promise.withResolvers<{ switched: boolean; studioName: string | null }>();
    check.mockImplementationOnce(() => beforeReturn.promise);
    await act(async () => { window.dispatchEvent(new Event("hone:page-studio-recheck")); });
    expect(check).toHaveBeenCalledTimes(2);
    await act(async () => { channels[0]!.onmessage!({ data: { studioId: A, studioName: "Studio A" } }); });
    expect(host.querySelector('[role="alertdialog"]')).toBeNull();
    await act(async () => { beforeReturn.resolve({ switched: true, studioName: "Studio B" }); });
    expect(host.querySelector('[role="alertdialog"]')).toBeNull();
  });
});
