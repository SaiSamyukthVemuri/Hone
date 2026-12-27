// @vitest-environment jsdom
import { act, createElement, useState, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attentionCookieName, overviewCookieName, parseAttentionCollapsed } from "@/lib/dashboard/dashboard-choices";

const h = vi.hoisted(() => ({ person: "p1", jar: new Map<string, { value: string; [k: string]: unknown }>(), saves: true }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    set: (cookie: { name: string; value: string }) => {
      if (!h.saves) throw new Error("not saved");
      h.jar.set(cookie.name, cookie);
    },
  }),
}));
vi.mock("@/lib/supabase/queries", () => ({ requirePractitionerWithStudio: async () => ({ practitioner: { id: h.person }, studio: { id: "s1" } }) }));

const { chooseAttentionAction, chooseOverviewAction } = await import("@/app/(app)/dashboard/choice-actions");
const { AttentionPanel, DashboardPanels } = await import("@/app/(app)/dashboard/attention-collapse");

function Task() {
  const [presses, setPresses] = useState(0);
  return createElement("button", { "data-testid": "task", onClick: () => setPresses(presses + 1) }, `Review intake ${presses}`);
}
const page = (attentionCollapsed: boolean) =>
  createElement(DashboardPanels, { attentionCollapsed, underBirthdays: false } as ComponentProps<typeof DashboardPanels>,
    createElement("a", { href: "#needs-attention", "data-testid": "tile" }, "Clients needing attention"),
    createElement(AttentionPanel, { count: "5" } as ComponentProps<typeof AttentionPanel>, createElement(Task)));

let root: Root;
let host: HTMLElement;
const find = <E extends HTMLElement>(id: string) => host.querySelector<E>(`[data-testid=${id}]`)!;
const control = () => find("needs-attention-collapse");
const body = () => host.querySelector<HTMLElement>("#needs-attention-body")!;
const press = (el: HTMLElement) => act(async () => el.click());
async function mount(collapsed: boolean) {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(page(collapsed)));
}
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Object.assign(h, { person: "p1", jar: new Map(), saves: true });
});
afterEach(async () => {
  if (host?.isConnected) await act(async () => root.unmount());
  host?.remove();
});

describe("the choice to collapse Needs attention", () => {
  it("is open for everybody until they choose", () => {
    expect([undefined, "", "open", "true"].map(parseAttentionCollapsed)).toEqual([false, false, false, false]);
    expect(parseAttentionCollapsed("collapsed")).toBe(true);
  });
  it("is kept by the server for a year and per person, apart from the overview", async () => {
    await chooseAttentionAction(true);
    await chooseOverviewAction(true);
    h.person = "p2";
    await chooseAttentionAction(false);
    expect(h.jar.get(attentionCookieName("p1"))).toMatchObject({ value: "collapsed", path: "/dashboard", maxAge: 31_536_000, httpOnly: true, sameSite: "lax" });
    expect(h.jar.get(attentionCookieName("p2"))?.value).toBe("open");
    expect(h.jar.get(overviewCookieName("p1"))?.value).toBe("open");
  });
  it("anything but true is saved as open", async () => {
    await chooseAttentionAction("collapsed");
    expect(h.jar.get(attentionCookieName("p1"))?.value).toBe("open");
  });
});

describe("the collapsed panel", () => {
  it("the first answer of the server is already collapsed, with the number still waiting", () => {
    const html = renderToStaticMarkup(page(true));
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('aria-label="Show Needs attention"');
    expect(html).toMatch(/<span[^>]*>5<\/span>/);
    expect(html).toContain("lg:grid-cols-[minmax(0,1fr)_3.5rem]");
    expect(renderToStaticMarkup(page(false))).not.toMatch(/<span[^>]*>5<\/span>/);
  });
  it("one press hides the list and gives Today the room; another brings back the same list, untouched", async () => {
    await mount(false);
    await press(find("task"));
    await press(control());
    expect(control().getAttribute("aria-expanded")).toBe("false");
    expect(body().className).toBe("hidden");
    expect(find("dashboard-panels").className).toContain("lg:grid-cols-[minmax(0,1fr)_3.5rem]");
    expect(h.jar.get("hone_attention_p1")?.value).toBe("collapsed");
    await press(control());
    expect(body().className).toBe("contents");
    expect(find("task").textContent).toBe("Review intake 1");
    expect(h.jar.get("hone_attention_p1")?.value).toBe("open");
  });
  it("keeps the keyboard on the same control and names what it controls", async () => {
    await mount(false);
    const before = control();
    before.focus();
    await press(before);
    expect(document.activeElement).toBe(before);
    expect(control()).toBe(before);
    expect(host.querySelector(`#${before.getAttribute("aria-controls")}`)).toBe(body());
    expect(before.getAttribute("aria-label")).toContain(before.querySelector("span")!.textContent!);
  });
  it("a link to the panel opens it without changing the saved choice", async () => {
    await mount(true);
    await press(find("tile"));
    expect(control().getAttribute("aria-expanded")).toBe("true");
    expect(h.jar.size).toBe(0);
  });
  it("still collapses when the choice cannot be saved", async () => {
    h.saves = false;
    await mount(false);
    await press(control());
    expect(control().getAttribute("aria-expanded")).toBe("false");
  });
});
