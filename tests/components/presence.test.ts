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

describe("ConfirmDialog has an entry, and no way out that anybody waits for", () => {
  const dialog = (open: boolean, on: { onConfirm?: () => void; onCancel?: () => void } = {}) =>
    h(ConfirmDialog, { open, title: "Charge the card?", description: "d", confirmLabel: "Charge", onConfirm: vi.fn(), onCancel: vi.fn(), ...on });

  it("fades in through the shared layer", () => {
    show(dialog(true));
    const parts = [...host.querySelectorAll<HTMLElement>('[data-presence="open"] [data-motion]')].map((el) => el.dataset.motion);
    expect(parts).toEqual(["backdrop", "sheet"]);
    expect(document.activeElement?.textContent).toBe("Charge");
  });

  it("is gone in the same step that closes it, with focus back on what opened it", () => {
    show(dialog(true));
    show(dialog(false));
    expect(host.innerHTML).toBe("");
    expect(document.activeElement).toBe(opener);
  });

  it("acts on the press itself, and Escape after closing does nothing", () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    show(dialog(true, { onConfirm, onCancel }));
    act(() => host.querySelector<HTMLElement>('[data-testid="confirm-dialog-confirm"]')!.click());
    expect(onConfirm).toHaveBeenCalledTimes(1);
    show(dialog(false, { onConfirm, onCancel }));
    act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("leaves nothing of itself beside the dialog that replaces it", () => {
    const both = (first: boolean, second: boolean) => h("div", null, dialog(first), h(ConfirmDialog, { open: second, title: "Finish this visit?", description: "d", confirmLabel: "Finish visit", onConfirm: vi.fn(), onCancel: vi.fn() }));
    show(both(true, false));
    show(both(false, true));
    expect([...host.querySelectorAll('[role="alertdialog"] h2')].map((el) => el.textContent)).toEqual(["Finish this visit?"]);
    expect(host.querySelectorAll("[inert]")).toHaveLength(0);
  });
});
