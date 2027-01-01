// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const completeAction = vi.fn();
let completeResult: () => Promise<boolean> = async () => false;
let statusCode = 200;
type SentRequest = { url: string; method: string; headers: Record<string, string> };
const sent: SentRequest[] = [];
vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const headers = Object.fromEntries(new Headers(init?.headers).entries());
  sent.push({ url, method: (init?.method ?? "GET").toUpperCase(), headers });
  if (url === "/api/getting-started/status") completeAction();
  const complete = await completeResult();
  return new Response(JSON.stringify(statusCode === 200 ? { complete } : { error: "forbidden" }), {
    status: statusCode,
    headers: { "Content-Type": "application/json" },
  });
});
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
    default: ({ href, children, prefetch, ...rest }: Record<string, unknown>) =>
      createElement("a", { href, ...rest, "data-prefetch": prefetch ?? "auto" }, children as never),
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
  statusCode = 200;
  sent.length = 0;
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

      it("shows the entry when the status route refuses or errors", async () => {
        completeResult = async () => true;
        for (const code of [401, 403, 500]) {
          statusCode = code;
          const h = render(menu.el("owner"));
          await open(h, menu.trigger);
          expect(entry(h), String(code)).not.toBeNull();
        }
      });

      it("opening the menu sends one plain GET and no Server Action POST, so nothing queues ahead of Sign out", async () => {
        completeResult = async () => true;
        const h = render(menu.el("owner"));
        await open(h, menu.trigger);
        expect(sent).toEqual([expect.objectContaining({ url: "/api/getting-started/status", method: "GET" })]);
        for (const request of sent) {
          expect(request.method).not.toBe("POST");
          expect(request.headers["next-action"]).toBeUndefined();
        }
      });

      it("reads again on every open, and shows what the newest read says", async () => {
        completeResult = async () => false;
        const h = render(menu.el("owner"));
        await open(h, menu.trigger);
        expect(entry(h)).not.toBeNull();
        await open(h, menu.trigger);
        completeResult = async () => true;
        await open(h, menu.trigger);
        expect(completeAction).toHaveBeenCalledTimes(2);
        expect(entry(h)).toBeNull();
      });

      it("stays hidden while the status is being read, on the first open and on a reopen", async () => {
        let answer: (complete: boolean) => void = () => {};
        completeResult = () => new Promise<boolean>((resolve) => { answer = resolve; });
        const h = render(menu.el("owner"));
        await open(h, menu.trigger);
        expect(h.querySelector('a[href="/settings"]')).not.toBeNull();
        expect(entry(h)).toBeNull();
        answer(false);
        await settle();
        expect(entry(h)).not.toBeNull();
        await open(h, menu.trigger);
        await open(h, menu.trigger);
        expect(completeAction).toHaveBeenCalledTimes(2);
        expect(entry(h)).toBeNull();
      });

      it("a slow answer from an earlier open cannot overwrite the current one", async () => {
        let finishFirst: (value: boolean) => void = () => {};
        completeResult = () => new Promise<boolean>((resolve) => { finishFirst = resolve; });
        const h = render(menu.el("owner"));
        await open(h, menu.trigger);
        await open(h, menu.trigger);
        completeResult = async () => false;
        await open(h, menu.trigger);
        expect(entry(h)).not.toBeNull();
        finishFirst(true);
        await settle();
        expect(completeAction).toHaveBeenCalledTimes(2);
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
  beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); });
  afterEach(() => { vi.useRealTimers(); });
  const debounce = () => act(async () => { await vi.advanceTimersByTimeAsync(300); });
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
  const shortcuts = [
    { id: "page:settings", type: "page" as const, title: "Settings", href: "/settings" },
    { id: "page:getting-started", type: "page" as const, title: "Getting Started", href: "/getting-started" },
  ];
  const search = (role: string) => createElement(GlobalSearch, { variant: "mobile", role, shortcuts });

  it.each(["mobile", "desktop"] as const)("shows %s shortcuts immediately and makes no empty or one-letter search", async (variant) => {
    const h = render(createElement(GlobalSearch, { variant, role: "practitioner", shortcuts }));
    await act(async () => {
      if (variant === "mobile") h.querySelector("button")!.click();
      else h.querySelector("input")!.focus();
    });
    expect(h.querySelector('a[href="/settings"]')).not.toBeNull();
    await debounce();
    await type(h, "a");
    expect(searchAction).not.toHaveBeenCalled();
    expect(entry(h)).not.toBeNull();
  });

  it("drops private results when the query is cleared and ignores a late answer", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    searchAction.mockImplementationOnce(async () => {
      await gate;
      return { ok: true, results: [page("late", "Late result", "/clients/late")] };
    });
    const h = render(search("practitioner"));
    await openSearch(h);
    await type(h, "late");
    expect(searchAction).toHaveBeenCalledWith("late");
    await type(h, "");
    await act(async () => { release(); });
    expect(h.querySelector('a[href="/clients/late"]')).toBeNull();
    expect(h.querySelector('a[href="/settings"]')).not.toBeNull();
    expect(searchAction).toHaveBeenCalledTimes(1);
  });

  it("reads nothing on mount, then reads once when search opens", async () => {
    completeResult = async () => false;
    const h = render(search("owner"));
    await settle();
    expect(completeAction).not.toHaveBeenCalled();
    await openSearch(h);
    expect(completeAction).toHaveBeenCalledTimes(1);
    expect(entry(h)).not.toBeNull();
    expect(entry(h)?.getAttribute("data-prefetch")).toBe("false");
  });

  it("keeps the shortcut hidden until the status is read", async () => {
    let answer: (complete: boolean) => void = () => {};
    completeResult = () => new Promise<boolean>((resolve) => { answer = resolve; });
    const h = render(search("owner"));
    await openSearch(h);
    expect(h.querySelector('a[href="/settings"]')).not.toBeNull();
    expect(entry(h)).toBeNull();
    await act(async () => { answer(false); });
    await settle();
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
    expect(entry(h)?.getAttribute("data-prefetch")).toBe("auto");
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

describe("HON-108 completion read transport", () => {
  it("the menus read completion through a GET route, never a Server Action", async () => {
    const { readFileSync, existsSync } = await import("node:fs");
    const hook = readFileSync("app/(app)/use-getting-started-complete.ts", "utf8");
    expect(hook).toMatch(/fetch\(GETTING_STARTED_STATUS_PATH/);
    expect(hook).toMatch(/method: "GET"/);
    expect(hook).not.toMatch(/from "\.\/[^"]*action/);
    expect(existsSync("app/(app)/getting-started-status-action.ts")).toBe(false);
  });
});

describe("HON-108 shell query budget", () => {
  it("the app shell renders without any setup-completion read", async () => {
    const { readFileSync } = await import("node:fs");
    for (const file of ["app/(app)/layout.tsx", "app/(app)/HeaderCluster.tsx"]) {
      const code = readFileSync(file, "utf8");
      expect(code, file).not.toMatch(/onboarding\/getting-started|getting-started-status|use-getting-started-complete|GettingStarted(Signals|Complete)/);
    }
  });
});
