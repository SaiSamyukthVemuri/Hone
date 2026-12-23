// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { choiceCookie, overviewCookieName, parseOverviewOpen, parseTodayView, todayViewCookieName } from "@/lib/dashboard/dashboard-choices";

const h = vi.hoisted(() => ({ person: "p1", jar: new Map<string, Record<string, unknown>>(), removed: [] as string[], saves: true, waiting: null as null | (() => void) }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => h.jar.get(name),
    getAll: () => [...h.jar.values()],
    set: (cookie: Record<string, unknown>) => {
      if (!h.saves) throw new Error("not saved");
      h.jar.set(String(cookie.name), cookie);
    },
    delete: (name: string) => h.removed.push(name),
  }),
}));
vi.mock("next/navigation", () => ({ redirect: vi.fn(), useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { signOut: async () => ({ error: null }) } }) }));
vi.mock("@/lib/supabase/queries", () => ({ requirePractitionerWithStudio: async () => ({ practitioner: { id: h.person }, studio: { id: "s1" } }) }));

const { chooseOverviewAction, chooseTodayViewAction } = await import("@/app/(app)/dashboard/choice-actions");
const { signOut } = await import("@/app/(app)/dashboard/actions");
const { Overview, OverviewPart, OverviewToggle } = await import("@/app/(app)/dashboard/overview");

beforeEach(() => {
  Object.assign(h, { person: "p1", jar: new Map(), removed: [], saves: true });
});

describe("what a person chose on the dashboard", () => {
  it("is kept by the server for a year, for the dashboard only, out of reach of page script", async () => {
    await chooseOverviewAction(true);
    await chooseTodayViewAction("detailed");
    const kept = { path: "/dashboard", maxAge: 31_536_000, sameSite: "lax", httpOnly: true, secure: false };
    expect([...h.jar.values()]).toEqual([
      { name: "hone_overview_p1", value: "open", ...kept },
      { name: "hone_today_view_p1", value: "detailed", ...kept },
    ]);
    expect(choiceCookie("any", "open", true).secure).toBe(true);
  });
  it("belongs to that person: two people on one iPad keep their own", async () => {
    await chooseOverviewAction(true);
    h.person = "p2";
    await chooseOverviewAction(false);
    expect(parseOverviewOpen(h.jar.get(overviewCookieName("p1"))?.value as string)).toBe(true);
    expect(parseOverviewOpen(h.jar.get(overviewCookieName("p2"))?.value as string)).toBe(false);
  });
  it("signing out leaves both choices in place", async () => {
    await chooseOverviewAction(true);
    await chooseTodayViewAction("detailed");
    await signOut();
    expect(h.removed).toEqual([]);
    expect([...h.jar.keys()]).toEqual([overviewCookieName("p1"), todayViewCookieName("p1")]);
  });
  it("anything unknown is a closed overview and the Compact view", async () => {
    await chooseOverviewAction("open");
    await chooseTodayViewAction({});
    expect([...h.jar.values()].map((cookie) => cookie.value)).toEqual(["closed", "compact"]);
    expect([parseOverviewOpen(undefined), parseOverviewOpen("true"), parseTodayView(undefined), parseTodayView("wide")]).toEqual([false, false, "compact", "compact"]);
  });
});

const page = (open: boolean) =>
  createElement(Overview, { open } as ComponentProps<typeof Overview>,
    createElement(OverviewToggle),
    createElement(OverviewPart, { part: "tiles" } as ComponentProps<typeof OverviewPart>, createElement("p", null, open ? "figures" : "frames")));

describe("Show overview", () => {
  let root: Root;
  let host: HTMLElement;
  const text = () => host.textContent;
  const toggle = () => host.querySelector<HTMLButtonElement>("[data-testid=overview-toggle]")!;
  const press = () => act(async () => toggle().click());
  const mount = async (open: boolean) => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    await act(async () => root.render(page(open)));
  };
  afterEach(async () => {
    if (host?.isConnected) await act(async () => root.unmount());
    host?.remove();
  });

  it("closed, the page carries nothing of it, not even an empty box", () => {
    const html = renderToStaticMarkup(page(false));
    expect(html).toContain("Show overview");
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toMatch(/overview-tiles|frames|figures/);
  });
  it("open, the first answer of the server already has it", () => {
    const html = renderToStaticMarkup(page(true));
    expect(html).toContain("Hide overview");
    expect(html).toContain("figures");
  });
  it("one press shows the frames at once and saves; the figures take their place when the server answers", async () => {
    await mount(false);
    await press();
    expect(text()).toBe("Hide overviewframes");
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    expect(h.jar.get("hone_overview_p1")?.value).toBe("open");
    await act(async () => root.render(page(true)));
    expect(text()).toBe("Hide overviewfigures");
  });
  it("one press hides it at once and saves", async () => {
    await mount(true);
    await press();
    expect(text()).toBe("Show overview");
    expect(h.jar.get("hone_overview_p1")?.value).toBe("closed");
  });
  it("when it cannot be opened it closes again and says so", async () => {
    await mount(false);
    h.saves = false;
    await press();
    expect(host.querySelector("[role=status]")?.textContent).toBe("Could not open the overview just now. Try again.");
    expect(toggle().textContent).toBe("Show overview");
    h.saves = true;
    await press();
    expect(host.querySelector("[role=status]")).toBeNull();
    expect(text()).toBe("Hide overviewframes");
  });
});
