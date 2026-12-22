// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

const { createElement: h, act, StrictMode, useEffect, useRef } = await import("react");
const { createRoot, hydrateRoot } = await import("react-dom/client");
const { renderToString } = await import("react-dom/server");
const { Presence, PRESENCE_EXIT_MS, usePresenceClosing } = await import("@/components/motion/presence");
const { ConfirmDialog } = await import("@/components/confirm-dialog");
const { useDialogKeyboard } = await import("@/components/use-dialog-keyboard");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const MODAL_QUERY = '[role="dialog"][aria-modal="true"]';
let host: HTMLElement;
let opener: HTMLButtonElement;
let root: ReturnType<typeof createRoot>;

function motion(reduced: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: reduced && query.includes("reduce") }));
}
const layer = () => host.querySelector<HTMLElement>("[data-presence]");
const phase = () => layer()?.dataset.presence ?? "closed";
const pass = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const show = (el: ReturnType<typeof h>) => act(() => root.render(el));

function Panel({ text = "first" }: { text?: string }) {
  return h("div", { role: "dialog", "aria-modal": "true" }, h("button", { autoFocus: true }, text));
}
const presence = (open: boolean, text?: string) => h(Presence, null, open && h(Panel, { text }));

beforeEach(() => {
  vi.useFakeTimers();
  motion(false);
  opener = document.body.appendChild(document.createElement("button"));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  opener.focus();
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Presence", () => {
  it("renders nothing while closed, and enters when it opens", () => {
    show(presence(false));
    expect(host.innerHTML).toBe("");
    show(presence(true));
    expect(phase()).toBe("open");
    expect(layer()!.hasAttribute("inert")).toBe(false);
    expect(document.querySelector(MODAL_QUERY)).not.toBeNull();
  });

  it("on close: keeps the last content on screen, but inert, hidden from assistive tech and no longer a modal, at once", () => {
    show(presence(true, "Ada"));
    show(presence(false));
    expect(phase()).toBe("closing");
    expect(host.textContent).toBe("Ada");
    expect(layer()!.hasAttribute("inert")).toBe(true);
    expect(layer()!.getAttribute("aria-hidden")).toBe("true");
    expect(document.querySelector(MODAL_QUERY)).toBeNull();
    expect(document.querySelector("dialog[open],[aria-modal=true]")).toBeNull();
  });

  it("returns focus to the opener when closing starts, not after the exit", () => {
    show(presence(true));
    expect(document.activeElement?.textContent).toBe("first");
    show(presence(false));
    expect(phase()).toBe("closing");
    expect(document.activeElement).toBe(opener);
  });

  it("leaves focus alone when the person has already moved it somewhere else", () => {
    const field = document.body.appendChild(document.createElement("input"));
    show(presence(true));
    field.focus();
    show(presence(false));
    expect(document.activeElement).toBe(field);
  });

  it("with returnFocus off, focus still does not stay inside the closing layer", () => {
    show(h(Presence, { returnFocus: false, children: h(Panel) }));
    show(h(Presence, { returnFocus: false, children: null }));
    expect(document.activeElement).toBe(document.body);
  });

  it("unmounts on its own clock, with no transitionend", () => {
    show(presence(true));
    show(presence(false));
    pass(PRESENCE_EXIT_MS - 1);
    expect(phase()).toBe("closing");
    pass(1);
    expect(host.innerHTML).toBe("");
  });

  it("the exit clock covers the exit transition and little more", () => {
    const ui = Number(/--hone-duration-ui:\s*(\d+)ms/.exec(readFileSync("app/globals.css", "utf8"))![1]);
    expect(PRESENCE_EXIT_MS).toBeGreaterThan(ui);
    expect(PRESENCE_EXIT_MS).toBeLessThanOrEqual(ui + 40);
  });

  it("reopened mid-exit: a live modal again, one copy, and the old clock cannot close it", () => {
    show(presence(true, "one"));
    show(presence(false));
    pass(PRESENCE_EXIT_MS / 2);
    show(presence(true, "two"));
    expect(phase()).toBe("open");
    expect(host.querySelectorAll("[data-presence]")).toHaveLength(1);
    expect(host.textContent).toBe("two");
    expect(document.querySelectorAll(MODAL_QUERY)).toHaveLength(1);
    expect(layer()!.hasAttribute("inert")).toBe(false);
    pass(PRESENCE_EXIT_MS * 2);
    expect(phase()).toBe("open");
    show(presence(false));
    pass(PRESENCE_EXIT_MS);
    expect(host.innerHTML).toBe("");
    expect(document.activeElement).toBe(opener);
  });

  it("behaves the same under StrictMode", () => {
    const strict = (open: boolean) => h(StrictMode, null, presence(open));
    show(strict(true));
    expect(phase()).toBe("open");
    show(strict(false));
    expect(phase()).toBe("closing");
    expect(document.activeElement).toBe(opener);
    pass(PRESENCE_EXIT_MS);
    expect(host.innerHTML).toBe("");
  });

  it("under reduced motion it is gone at once", () => {
    motion(true);
    show(presence(true));
    show(presence(false));
    expect(host.innerHTML).toBe("");
    expect(document.activeElement).toBe(opener);
  });

  it("unmounted by navigation mid-exit: no timer is left running", () => {
    show(presence(true));
    const started = vi.spyOn(window, "setTimeout");
    const stopped = vi.spyOn(window, "clearTimeout");
    show(presence(false));
    const exit = started.mock.results[started.mock.calls.findIndex((c) => c[1] === PRESENCE_EXIT_MS)]!.value;
    show(h("p", null, "next page"));
    expect(stopped).toHaveBeenCalledWith(exit);
    pass(PRESENCE_EXIT_MS);
    expect(host.textContent).toBe("next page");
  });

  it("something already open in the server's page appears without entering", () => {
    act(() => root.unmount());
    host.innerHTML = renderToString(presence(true));
    act(() => { root = hydrateRoot(host, presence(true)); });
    expect(phase()).toBe("static");
  });

  it("tells its content that it is leaving, so an Escape during the exit is not handled twice", () => {
    const onClose = vi.fn();
    function Drawer() {
      const { panelRef } = useDialogKeyboard<HTMLDivElement>({ open: true, onClose });
      return h("div", { ref: panelRef, tabIndex: -1 }, usePresenceClosing() ? "leaving" : "here");
    }
    show(h(Presence, null, h(Drawer)));
    const escape = () => act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    escape();
    expect(onClose).toHaveBeenCalledTimes(1);
    show(h(Presence, null, null));
    expect(host.textContent).toBe("leaving");
    escape();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("a dialog that hands focus back only when it unmounts cannot take it from a field in use", () => {
    function OldDialog() {
      const from = useRef<Element | null>(null);
      useEffect(() => {
        from.current = opener;
        return () => (from.current as HTMLElement).focus();
      }, []);
      return h("div", null, "old");
    }
    const field = document.body.appendChild(document.createElement("input"));
    show(h(Presence, null, h(OldDialog)));
    show(h(Presence, null, null));
    field.focus();
    pass(PRESENCE_EXIT_MS);
    expect(host.innerHTML).toBe("");
    expect(document.activeElement).toBe(field);
  });
});

describe("ConfirmDialog on Presence", () => {
  const dialog = (open: boolean, title: string, onConfirm = vi.fn()) =>
    h(ConfirmDialog, { open, title, description: "d", confirmLabel: "Charge", onConfirm, onCancel: vi.fn() });

  it("keeps its words while it leaves, and is not a modal any more", () => {
    show(dialog(false, ""));
    show(dialog(true, "Charge the card?"));
    expect(document.activeElement?.textContent).toBe("Charge");
    show(dialog(false, ""));
    expect(host.querySelector("h2")?.textContent).toBe("Charge the card?");
    expect(document.querySelector('[aria-modal="true"]')).toBeNull();
    expect(host.querySelector('[role="alertdialog"]')!.closest("[inert]")).not.toBeNull();
    expect(document.activeElement).toBe(opener);
    pass(PRESENCE_EXIT_MS);
    expect(host.innerHTML).toBe("");
  });

  it("ignores Escape once it is leaving", () => {
    const onCancel = vi.fn();
    const el = (open: boolean) => h(ConfirmDialog, { open, title: "t", description: "d", confirmLabel: "Go", onConfirm: vi.fn(), onCancel });
    show(el(true));
    show(el(false));
    act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("a leaving dialog cannot be mistaken for, or answer for, the one that replaced it", () => {
    const finish = { confirm: vi.fn(), cancel: vi.fn() };
    const charge = { confirm: vi.fn(), cancel: vi.fn() };
    const both = (first: boolean, second: boolean) =>
      h("div", null,
        h(ConfirmDialog, { open: first, title: "Finish this visit?", description: "d", confirmLabel: "Finish visit", onConfirm: finish.confirm, onCancel: finish.cancel }),
        h(ConfirmDialog, { open: second, title: "Charge the card?", description: "d", confirmLabel: "Charge", onConfirm: charge.confirm, onCancel: charge.cancel }));
    show(both(true, false));
    show(both(false, true));

    const all = (id: string) => [...host.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)];
    expect(host.querySelectorAll('[role="alertdialog"]')).toHaveLength(2);
    expect(all("confirm-dialog").map((d) => d.querySelector("h2")?.textContent)).toEqual(["Charge the card?"]);
    expect(all("confirm-dialog-confirm").map((b) => b.textContent)).toEqual(["Charge"]);
    expect(all("confirm-dialog-cancel")).toHaveLength(1);

    const leaving = host.querySelector<HTMLElement>('[inert] [role="alertdialog"]')!;
    act(() => { for (const b of leaving.querySelectorAll("button")) b.click(); });
    act(() => { leaving.parentElement!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); });
    expect(finish.confirm).not.toHaveBeenCalled();
    expect(finish.cancel).not.toHaveBeenCalled();

    act(() => all("confirm-dialog-confirm")[0]!.click());
    expect(charge.confirm).toHaveBeenCalledTimes(1);
  });

  it("the confirm button keeps room for both of its labels while it works", () => {
    const el = (pending: boolean) => h(ConfirmDialog, { open: true, title: "t", description: "d", confirmLabel: "Finish visit", busyLabel: "Completing…", pending, onConfirm: vi.fn(), onCancel: vi.fn() });
    const label = () => host.querySelector<HTMLElement>('[data-testid="confirm-dialog-confirm"] [data-reserve]');
    show(el(false));
    expect([label()?.textContent, label()?.dataset.reserve]).toEqual(["Finish visit", "Completing…"]);
    show(el(true));
    expect([label()?.textContent, label()?.dataset.reserve]).toEqual(["Completing…", "Finish visit"]);
  });
});
