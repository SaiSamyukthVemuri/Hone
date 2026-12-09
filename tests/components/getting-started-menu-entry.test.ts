// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const completeAction = vi.fn();
let completeResult: () => Promise<boolean> = async () => false;
vi.mock("@/app/(app)/getting-started-status-action", () => ({
  gettingStartedCompleteAction: () => {
    completeAction();
    return completeResult();
  },
}));
vi.mock("@/app/(app)/dashboard/actions", () => ({ signOut: vi.fn() }));
const page = (id: string, title: string, href: string) => ({ id: `page:${id}`, type: "page", title, href });
const searchAction = vi.fn(async (q: string) => ({
  ok: true as const,
  results:
    q.trim().length < 2
      ? [page("settings", "Settings", "/settings"), page("getting-started", "Getting Started", "/getting-started")]
      : [page("getting-started", "Getting Started", "/getting-started")],
}));
vi.mock("@/app/(app)/global-search-actions", () => ({
  globalSearchAction: (q: string) => searchAction(q),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard",
  useRouter: () => ({ push: vi.fn(), prefetch: vi.fn() }),
}));
vi.mock("next/link", async () => {
  const { createElement } = await import("react");
  return {
    default: ({ href, children, ...rest }: Record<string, unknown>) =>
      createElement("a", { href, ...rest }, children as never),
  };
});

const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { AccountMenu } = await import("@/app/(app)/AccountMenu");
const { MobileMenu } = await import("@/app/(app)/MobileMenu");
const { GlobalSearch } = await import("@/app/(app)/GlobalSearch");
const { SignOutFlightProvider } = await import("@/app/(app)/signout-flight");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mounts: HTMLElement[] = [];
function render(el: ReturnType<typeof createElement>) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  mounts.push(host);
  act(() => createRoot(host).render(createElement(SignOutFlightProvider, null, el)));
  return host;
}
const settle = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

const MENUS = [
  {
    name: "AccountMenu",
    el: (role: string) =>
      createElement(AccountMenu, { displayName: "Owner One", studioName: "Studio", role, admin: false, canSwitchStudio: true }),
    trigger: 'button[aria-label="Open account menu"]',
  },
  {
    name: "MobileMenu",
    el: (role: string) =>
      createElement(MobileMenu, { displayName: "Owner One", studioName: "Studio", role, admin: false, canSwitchStudio: true }),
    trigger: 'button[aria-controls="mobile-navigation-panel"]',
  },
] as const;

const entry = (h: HTMLElement) => h.querySelector('a[href="/getting-started"]');
const open = async (h: HTMLElement, selector: string) => {
  await act(async () => { (h.querySelector(selector) as HTMLButtonElement).click(); });
  await settle();
};

beforeEach(() => {
  completeAction.mockReset();
  searchAction.mockClear();
});
afterEach(() => { mounts.splice(0).forEach((m) => m.remove()); });

describe("HON-108 Getting Started menu entry", () => {
  for (const menu of MENUS) {
    describe(menu.name, () => {
      it("reads nothing on mount, then reads once when the menu opens", async () => {
        completeResult = async () => false;
        const h = render(menu.el("owner"));
        await settle();
        expect(completeAction).not.toHaveBeenCalled();
        await open(h, menu.trigger);
        expect(completeAction).toHaveBeenCalledTimes(1);
      });

      it("hides the entry once setup is complete, and keeps Settings", async () => {
        completeResult = async () => true;
        const h = render(menu.el("owner"));
        await open(h, menu.trigger);
        expect(entry(h)).toBeNull();
        expect(h.querySelector('a[href="/settings"]')).not.toBeNull();
      });

      it("shows the entry while setup is incomplete", async () => {
        completeResult = async () => false;
        const h = render(menu.el("owner"));
        await open(h, menu.trigger);
        expect(entry(h)).not.toBeNull();
      });

      it("shows the entry when the read fails", async () => {
        completeResult = () => Promise.reject(new Error("offline"));
        const h = render(menu.el("owner"));
        await open(h, menu.trigger);
        expect(entry(h)).not.toBeNull();
      });

      it("never reads for staff, who never see the entry", async () => {
        completeResult = async () => false;
        const h = render(menu.el("practitioner"));
        await open(h, menu.trigger);
        expect(completeAction).not.toHaveBeenCalled();
        expect(entry(h)).toBeNull();
      });
    });
  }
});

describe("HON-108 Getting Started search shortcut", () => {
  const debounce = () => act(async () => { await new Promise((r) => setTimeout(r, 300)); });
  const openSearch = async (h: HTMLElement) => {
    await act(async () => { (h.querySelector('button[aria-label="Search Hone"]') as HTMLButtonElement).click(); });
    await debounce();
  };
  const type = async (h: HTMLElement, value: string) => {
    const input = h.querySelector('input[type="search"]') as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await debounce();
  };
  const search = (role: string) => createElement(GlobalSearch, { variant: "mobile", role });

  it("reads nothing on mount, then reads once when search opens", async () => {
    completeResult = async () => false;
    const h = render(search("owner"));
    await settle();
    expect(completeAction).not.toHaveBeenCalled();
    await openSearch(h);
    expect(completeAction).toHaveBeenCalledTimes(1);
    expect(entry(h)).not.toBeNull();
  });

  it("drops the shortcut once setup is complete, but a typed search still finds the page", async () => {
    completeResult = async () => true;
    const h = render(search("owner"));
    await openSearch(h);
    expect(h.querySelector('a[href="/settings"]')).not.toBeNull();
    expect(entry(h)).toBeNull();
    await type(h, "getting");
    expect(entry(h)).not.toBeNull();
    expect(completeAction).toHaveBeenCalledTimes(1);
  });

  it("never reads for staff", async () => {
    completeResult = async () => true;
    const h = render(search("practitioner"));
    await openSearch(h);
    expect(completeAction).not.toHaveBeenCalled();
    expect(entry(h)).not.toBeNull();
  });
});

describe("HON-108 shell query budget", () => {
  it("the app shell renders without any setup-completion read", async () => {
    const { readFileSync } = await import("node:fs");
    for (const file of ["app/(app)/layout.tsx", "app/(app)/HeaderCluster.tsx"]) {
      const code = readFileSync(file, "utf8");
      expect(code, file).not.toMatch(/onboarding\/getting-started|getting-started-status-action|GettingStarted(Signals|Complete)/);
    }
  });
});
