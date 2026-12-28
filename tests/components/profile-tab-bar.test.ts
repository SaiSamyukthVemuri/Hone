import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
let transitionPending = false;
let requestedTab: string | null = null;
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    default: actual,
    useTransition: () => [transitionPending, (fn: () => void) => fn()],
    useState: (init: unknown) =>
      init === null ? [requestedTab, () => undefined] : actual.useState(init),
  };
});
vi.mock("next/navigation", () => ({
  usePathname: () => "/clients/CLIENT_ID",
  useRouter: () => ({ push: () => undefined }),
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("next/link", async () => {
  const react = await import("react");
  return {
    default: (props: { href: string; className?: string; children?: ReactNode }) =>
      react.createElement(
        "a",
        { href: props.href, className: props.className },
        props.children,
      ),
    useLinkStatus: () => ({ pending: false }),
  };
});
const { createElement } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { ProfileTabBar } = await import("@/components/profile-tab-bar");
const { profileTabsFor } = await import("@/lib/clients/profile-tabs");
type Tab = {
  label: string;
  disabled: boolean;
  ariaCurrent: string | null;
  ariaBusy: string | null;
  hasMark: boolean;
};
function render(state: {
  pending: boolean;
  active: string;
  requested: string | null;
}) {
  transitionPending = state.pending;
  requestedTab = state.requested;
  return renderToStaticMarkup(
    createElement(ProfileTabBar, {
      active: state.active as Parameters<typeof ProfileTabBar>[0]["active"],
      tabs: profileTabsFor({ isOwner: true }),
    }),
  );
}
function tabs(html: string): Tab[] {
  const out: Tab[] = [];
  const re = /<button([^>]*)>([\s\S]*?)<\/button>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const attrs = m[1];
    const body = m[2];
    out.push({
      label: (body.match(/>([^<>]+)</)?.[1] ?? "").trim(),
      disabled: /\sdisabled(?:=""|\s|$)/.test(attrs),
      ariaCurrent: attrs.match(/aria-current="([^"]*)"/)?.[1] ?? null,
      ariaBusy: attrs.match(/aria-busy="([^"]*)"/)?.[1] ?? null,
      hasMark: /animate-spin/.test(body),
    });
  }
  return out;
}
const liveRegion = (html: string) => {
  const spoken = [...html.matchAll(/role="status"[^>]*>([^<]*)</g)]
    .map((m) => m[1])
    .filter((text) => text !== "");
  expect(spoken.length).toBeLessThanOrEqual(1);
  return spoken[0] ?? "";
};
const markCount = (html: string) => (html.match(/animate-spin/g) ?? []).length;
const find = (html: string, label: string) =>
  tabs(html).find((t) => t.label === label);
describe("UI-01D: the current tab stays truthful", () => {
  it("marks exactly one tab current at rest, and busies none", () => {
    const html = render({ pending: false, active: "overview", requested: null });
    const current = tabs(html).filter((t) => t.ariaCurrent === "page");
    expect(current).toHaveLength(1);
    expect(current[0]?.label).toBe("Overview");
    expect(tabs(html).every((t) => t.ariaBusy === null)).toBe(true);
    expect(markCount(html)).toBe(0);
    expect(liveRegion(html)).toBe("");
  });
  it("does NOT move aria-current to the pending target", () => {
    const html = render({
      pending: true,
      active: "overview",
      requested: "sessions",
    });
    expect(find(html, "Overview")?.ariaCurrent).toBe("page");
    expect(find(html, "Sessions")?.ariaCurrent).toBeNull();
    expect(tabs(html).filter((t) => t.ariaCurrent === "page")).toHaveLength(1);
  });
  it("promotes the target to current once navigation commits", () => {
    const html = render({
      pending: false,
      active: "sessions",
      requested: "sessions",
    });
    expect(find(html, "Sessions")?.ariaCurrent).toBe("page");
    expect(find(html, "Overview")?.ariaCurrent).toBeNull();
    expect(find(html, "Sessions")?.ariaBusy).toBeNull();
    expect(markCount(html)).toBe(0);
  });
});
describe("UI-01D: the pending target is represented separately", () => {
  it("busies the tapped tab, and only that one", () => {
    const html = render({
      pending: true,
      active: "overview",
      requested: "sessions",
    });
    const busy = tabs(html).filter((t) => t.ariaBusy === "true");
    expect(busy).toHaveLength(1);
    expect(busy[0]?.label).toBe("Sessions");
    expect(liveRegion(html)).toBe("Opening Sessions…");
  });
  it("keeps the requested label visible and the panel named for the committed tab", () => {
    const html = render({ pending: true, active: "overview", requested: "sessions" });
    expect(html).toContain('id="profile-tab-overview" aria-controls="profile-tab-panel"');
    expect(html).toContain("<span>Sessions</span>");
    expect(find(html, "Sessions")?.hasMark).toBe(true);
  });
  it("disables NO tab while a navigation is in flight", () => {
    const html = render({
      pending: true,
      active: "overview",
      requested: "sessions",
    });
    expect(tabs(html).some((t) => t.disabled)).toBe(false);
    expect(html).not.toContain("disabled:opacity-60");
  });
  it("says the REQUEST, never the outcome", () => {
    const html = render({
      pending: true,
      active: "overview",
      requested: "notes",
    });
    expect(liveRegion(html)).toBe("Opening Notes…");
    expect(liveRegion(html)).not.toMatch(/opened|loaded|done/i);
  });
  it("mounts the live region at all times, empty at rest", () => {
    const idle = render({ pending: false, active: "overview", requested: null });
    expect(liveRegion(idle)).toBe("");
    expect(idle).toContain('role="status"');
  });
});
describe("UI-01D: pending state cannot go stale", () => {
  it("clears when an aborted or failed navigation settles", () => {
    const html = render({
      pending: false,
      active: "overview",
      requested: "sessions",
    });
    expect(tabs(html).every((t) => t.ariaBusy === null)).toBe(true);
    expect(markCount(html)).toBe(0);
    expect(liveRegion(html)).toBe("");
    expect(find(html, "Overview")?.ariaCurrent).toBe("page");
  });
  it("moves the acknowledgement to the newest target, never duplicating it", () => {
    const first = render({
      pending: true,
      active: "overview",
      requested: "sessions",
    });
    const second = render({
      pending: true,
      active: "overview",
      requested: "notes",
    });
    expect(find(first, "Sessions")?.ariaBusy).toBe("true");
    expect(find(second, "Sessions")?.ariaBusy).toBeNull();
    expect(find(second, "Notes")?.ariaBusy).toBe("true");
    expect(markCount(second)).toBe(1);
    expect(tabs(second).filter((t) => t.ariaBusy === "true")).toHaveLength(1);
  });
});
describe("UI-01D: a spinner is not the proof, and the mobile control is untouched", () => {
  it("would fail a spinner-only implementation", () => {
    const html = render({
      pending: true,
      active: "overview",
      requested: "sessions",
    });
    const target = find(html, "Sessions");
    expect(target?.hasMark).toBe(true);
    expect(target?.ariaBusy).toBe("true");
    expect(target?.ariaCurrent).toBeNull();
    expect(target?.disabled).toBe(false);
    expect(find(html, "Overview")?.ariaCurrent).toBe("page");
  });
  it("never disables a tab mid-flight, so keyboard focus survives (PB-F1); one row at every width, no select", () => {
    const pendingHtml = render({ pending: true, active: "overview", requested: "sessions" });
    expect(pendingHtml).not.toMatch(/<select/);
    for (const label of ["Overview", "Sessions"]) expect(find(pendingHtml, label)?.disabled).toBe(false);
  });
  it("sticks BELOW the sticky app header, on desktop tabs and the 390 select alike (Codex P2)", () => {
    const html = render({ pending: false, active: "overview", requested: null });
    const nav = html.match(/<nav([^>]*)>/)?.[1] ?? "";
    expect(nav).toMatch(/sticky top-14 z-20/);
    expect(nav).not.toMatch(/top-0/);
    const src = readFileSync("components/profile-tab-bar.tsx", "utf8");
    expect(src).toMatch(/const headerHeight = useAppHeaderHeight\(\);/);
    expect(readFileSync("components/use-app-header-height.ts", "utf8")).toMatch(/querySelector\("header"\)/);
    expect(src).toMatch(/style=\{headerHeight > 0 \? \{ top: headerHeight \} : undefined\}/);
    expect(src).toMatch(/top < headerHeight/);
    const layout = readFileSync("app/(app)/layout.tsx", "utf8");
    expect(layout).toMatch(/<header className="sticky top-0 z-30/);
  });
  it("the profile page renders the tab bar as a sibling of the tab content, so its sticky has the whole page to travel (Codex P2 on #2242)", () => {
    const page = readFileSync("app/(app)/clients/[id]/page.tsx", "utf8");
    const between = page.slice(page.indexOf("<ProfileTabBar"), page.indexOf('data-testid="profile-tab-content"'));
    expect(between).toMatch(/^<ProfileTabBar [^\n]*\/>\s*<div $/);
  });
});
describe("the scrolling tab row keeps its tab semantics", () => {
  it("one tablist, one tab per section, and only the active tab is aria-selected", () => {
    const html = render({ pending: false, active: "notes", requested: null });
    expect(html.match(/role="tablist"/g) ?? []).toHaveLength(1);
    const tabsHtml = html.match(/<button[^>]*role="tab"[^>]*>/g) ?? [];
    expect(tabsHtml.length).toBeGreaterThanOrEqual(6);
    expect(tabsHtml.filter(t => /tabindex="0"/i.test(t))).toEqual([expect.stringContaining('aria-selected="true"')]);
    expect(tabsHtml.every(t => t.includes("font-medium") && !t.includes("font-semibold"))).toBe(true);
    expect(tabsHtml.filter((t) => /aria-selected="true"/.test(t))).toHaveLength(1);
    expect(find(html, "Notes")?.ariaCurrent).toBe("page");
  });
});
