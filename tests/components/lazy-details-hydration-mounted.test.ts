// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement, startTransition } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";

import { LazyDetails } from "@/components/waitlist/lazy-details";

// HON-109. The other LazyDetails tests render to a string and read source text, so nothing there hydrates on a client. This one does: it renders the
// server HTML, hydrates it with hydrateRoot in a real DOM (jsdom), and asks the DOM which nodes React has attached to. React marks every node it has
// hydrated with a `__reactProps$…` key, so "no React props on the row's controls" IS "the row body was left dehydrated".
// The control for that claim is the <summary>, which sits OUTSIDE the lazy body and must be hydrated: a check that passes while the whole tree is
// unhydrated proves nothing.

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const props = (p: Record<string, unknown>) => p as unknown as Parameters<typeof LazyDetails>[0];
const tree = () =>
  createElement(
    LazyDetails,
    props({ "data-testid": "row", summary: createElement("summary", { "data-testid": "sum" }, "View details") }),
    createElement(
      "form",
      { "data-testid": "body-form", action: "/x", method: "post" },
      createElement("select", { name: "preference", "data-testid": "body-select" }, createElement("option", { value: "a" }, "A")),
      createElement("button", { type: "submit", "data-testid": "body-button" }, "Record"),
    ),
  );

const isHydrated = (el: Element | null) => !!el && Object.keys(el).some((k) => k.startsWith("__reactProps"));

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

/** Server HTML as the SERVER makes it (no `window`, so the gate is a settled promise and the render never suspends), then hydrated in the DOM. */
async function hydrate() {
  vi.stubGlobal("window", undefined);
  let html: string;
  try {
    html = renderToString(tree());
  } finally {
    vi.unstubAllGlobals();
  }
  expect(html, "the server render never suspends").not.toContain("<!--$!-->");
  host = document.createElement("div");
  host.innerHTML = html;
  document.body.appendChild(host);
  await act(async () => {
    root = hydrateRoot(host!, tree());
  });
  return host;
}
const q = (h: HTMLElement, id: string) => h.querySelector(`[data-testid="${id}"]`);
const bodyHydrated = (h: HTMLElement) => ["body-form", "body-select", "body-button"].map((id) => isHydrated(q(h, id)));

describe("LazyDetails leaves the row body dehydrated until the row is reached (hydrated for real in jsdom)", () => {
  it("baseline: the row's own <details> and <summary> ARE hydrated, the body's controls are NOT, and nothing is hidden", async () => {
    const h = await hydrate();
    expect(isHydrated(q(h, "row")), "the details element is hydrated").toBe(true);
    expect(isHydrated(q(h, "sum")), "the summary (outside the lazy body) is hydrated: the control for every 'not hydrated' claim below").toBe(true);
    expect(bodyHydrated(h), "form, select and button carry no React props").toEqual([false, false, false]);
    expect(q(h, "body-button")?.textContent, "the body is still on the page, never replaced by a fallback").toBe("Record");
  });

  const reach: [string, (h: HTMLElement) => void][] = [
    ["pointerenter", (h) => q(h, "row")!.dispatchEvent(new MouseEvent("pointerover", { bubbles: true, relatedTarget: null }))],
    ["focus", (h) => q(h, "sum")!.dispatchEvent(new FocusEvent("focusin", { bubbles: true }))],
    ["toggle", (h) => q(h, "row")!.dispatchEvent(new Event("toggle"))],
  ];
  for (const [name, fire] of reach) {
    it(`${name} reaches the row: before it the body is dehydrated, after it the body IS hydrated`, async () => {
      const h = await hydrate();
      expect(bodyHydrated(h), "not hydrated before").toEqual([false, false, false]);
      await act(async () => {
        fire(h);
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
      });
      expect(bodyHydrated(h), `hydrated after ${name}`).toEqual([true, true, true]);
    });
  }
});

// A server action revalidates the page, and Next applies the new tree in a TRANSITION. If any row that nobody has reached is still gated (a promise that
// never settles), that row suspends the transition and the page keeps showing the old tree: the action ran, the stored result is right, and the screen
// never says so (the owner-records-SMS-consent regression, e2e/new-client-waitlist.spec.ts).
describe("a refreshed page still commits while another row has not been reached", () => {
  const rows = (v: string) =>
    createElement(
      "div",
      null,
      ["a", "b"].map((id) =>
        createElement(
          LazyDetails,
          props({ key: id, "data-testid": `row-${id}`, summary: createElement("summary", { "data-testid": `sum-${id}` }, `Row ${id}`) }),
          createElement("p", { "data-testid": `status-${id}` }, `${id}: ${v}`),
        ),
      ),
    );

  it("row A (reached) shows the new server result although row B was never reached", async () => {
    vi.stubGlobal("window", undefined);
    let html: string;
    try {
      html = renderToString(rows("before"));
    } finally {
      vi.unstubAllGlobals();
    }
    host = document.createElement("div");
    host.innerHTML = html;
    document.body.appendChild(host);
    await act(async () => {
      root = hydrateRoot(host!, rows("before"));
    });
    await act(async () => {
      q(host!, "row-a")!.dispatchEvent(new MouseEvent("pointerover", { bubbles: true, relatedTarget: null }));
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(q(host!, "status-a")?.textContent).toBe("a: before");

    // The refresh: the same page, new server output, applied in a transition (what Next does with a server action's response).
    await act(async () => {
      startTransition(() => root!.render(rows("after")));
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(q(host!, "status-a")?.textContent, "the reached row shows the result").toBe("a: after");
    expect(q(host!, "status-b")?.textContent, "the unreached row shows the new server output too").toBe("b: after");
  });
});

// A row that MOUNTS on the client (a new entry, a filter soft-navigation) has no server HTML to leave dehydrated, so it must show its body and have its
// controls live at once. The gate belongs to hydration only.
describe("a row mounted on the client after hydration renders its body at once", () => {
  const row = (id: string) =>
    createElement(
      LazyDetails,
      props({ key: id, "data-testid": `row-${id}`, summary: createElement("summary", { "data-testid": `sum-${id}` }, `Row ${id}`) }),
      createElement("form", { "data-testid": `form-${id}` }, createElement("button", { type: "button", "data-testid": `btn-${id}` }, "Record")),
    );
  const list = (ids: string[]) => createElement("div", null, ids.map(row));

  it("a new row added in a transition has its body, and its controls are hydrated, without being reached", async () => {
    vi.stubGlobal("window", undefined);
    let html: string;
    try {
      html = renderToString(list(["a"]));
    } finally {
      vi.unstubAllGlobals();
    }
    host = document.createElement("div");
    host.innerHTML = html;
    document.body.appendChild(host);
    await act(async () => {
      root = hydrateRoot(host!, list(["a"]));
    });
    expect(isHydrated(q(host!, "btn-a")), "the server-rendered row stays dehydrated until reached (control)").toBe(false);

    await act(async () => {
      startTransition(() => root!.render(list(["a", "b"])));
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(q(host!, "btn-b")?.textContent, "the new row's body is on the page").toBe("Record");
    expect(isHydrated(q(host!, "btn-b")), "and its control is live, with nobody having reached the row").toBe(true);
  });
});
