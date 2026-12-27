// @vitest-environment jsdom
// A press on Checkout that comes before the app is loaded opens the window once it is. The script is the real text, run in this page.
import { act, createElement as h, useState } from "react";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const opened = vi.hoisted(() => ({ windows: 0, close: () => {} }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock("@/app/(app)/calendar/actions", () => ({ markAppointmentCompleteAction: vi.fn(async () => ({ ok: true })) }));
vi.mock("@/components/completed-visit-checkout", async () => {
  const { createElement, useEffect } = await import("react");
  return {
    CompletedVisitCheckout: ({ onClose }: { onClose: () => void }) => {
      useEffect(() => { opened.windows += 1; }, []);
      opened.close = onClose;
      return createElement("div", { role: "dialog" });
    },
  };
});
const { CheckoutButton } = await import("@/components/checkout-button");
const { MarkAppointmentCompleteControl } = await import("@/components/appointment/mark-complete-control");
const { markAppointmentCompleteAction } = await import("@/app/(app)/calendar/actions");
const { KEEP_PRESS_SCRIPT, KeepPressScript } = await import("@/components/kept-press");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const added: [string, EventListener][] = [];
const listen = window.addEventListener.bind(window);
let root: Root | null = null;
let box: HTMLElement;
let note: HTMLTextAreaElement;
const onOpen = vi.fn();
const completed = (id = "visit-a") => h(CheckoutButton, { appointmentId: id, status: "completed" });
const confirmed = (id = "visit-a", startsAt = "2026-01-01T10:00:00Z") =>
  h(MarkAppointmentCompleteControl, { appointmentId: id, startsAt, checkout: { onOpen, onCompleted: () => undefined } });
const buttons = () => [...box.querySelectorAll<HTMLButtonElement>("button")].filter((b) => b.textContent === "Checkout");
const press = (i = 0) => buttons()[i]!.click();
const rest = () => act(async () => { await vi.advanceTimersByTimeAsync(1); });
const start = async (what: ReturnType<typeof h>) => {
  await act(async () => { root = hydrateRoot(box, what); });
  await rest();
};
const early = (what: ReturnType<typeof h>) => { box.innerHTML = renderToString(what); };
const runScript = () => {
  window.addEventListener = ((name: string, f: EventListener, how?: AddEventListenerOptions) => { added.push([name, f]); listen(name, f, how); }) as typeof window.addEventListener;
  window.eval(KEEP_PRESS_SCRIPT);
  window.addEventListener = listen;
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"], now: Date.parse("2026-02-01T10:00:00Z") });
  opened.windows = 0;
  onOpen.mockClear();
  vi.mocked(markAppointmentCompleteAction).mockClear();
  box = document.body.appendChild(document.createElement("div"));
  note = document.body.appendChild(document.createElement("textarea"));
  runScript();
});
afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = null;
  box.remove();
  note.remove();
  for (const [name, f] of added.splice(0)) window.removeEventListener(name, f, { capture: true });
  delete window.keptPress;
  vi.useRealTimers();
});

describe("a Checkout press before the app is loaded", () => {
  it("opens the window of a completed visit once", async () => {
    early(completed());
    press();
    await start(completed());
    expect(opened.windows).toBe(1);
  });

  it("opens the dialog of a confirmed visit once and finishes nothing", async () => {
    early(confirmed());
    press();
    await start(confirmed());
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[role="alertdialog"],[role="dialog"]')).not.toBeNull();
    expect(markAppointmentCompleteAction).not.toHaveBeenCalled();
  });

  it("is dropped when the confirmed visit has not started yet", async () => {
    const later = () => confirmed("visit-a", "2026-02-01T11:00:00Z");
    early(later());
    buttons()[0]!.disabled = false;
    press();
    buttons()[0]!.disabled = true;
    await start(later());
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("opens only the visit that was pressed", async () => {
    const both = () => h("div", null, completed("visit-a"), confirmed("visit-b"));
    early(both());
    press(1);
    await start(both());
    expect(opened.windows).toBe(0);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("opens one window when the visit has two buttons", async () => {
    const both = () => h("div", null, completed(), completed());
    early(both());
    press();
    await start(both());
    expect(opened.windows).toBe(1);
  });

  it.each<[string, () => void]>([
    ["after more than five seconds", () => { vi.advanceTimersByTime(5001); }],
    ["after Escape", () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); }],
    ["after typing", () => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true })); }],
    ["after the focus moved to a note", () => { note.focus(); }],
    ["after a press elsewhere", () => { document.body.click(); }],
    ["after leaving the page", () => { window.dispatchEvent(new Event("pagehide")); }],
    ["after the button scrolled away", () => {
      buttons()[0]!.getBoundingClientRect = () => ({ top: 25 }) as DOMRect;
      document.dispatchEvent(new Event("scroll"));
    }],
  ])("opens nothing %s", async (_, meanwhile) => {
    early(completed());
    press();
    meanwhile();
    await start(completed());
    expect(opened.windows).toBe(0);
  });

  it.each<[string, () => void]>([
    ["just under five seconds", () => { vi.advanceTimersByTime(4900); }],
    ["the focus came back to the pressed button", () => { buttons()[0]!.focus(); }],
    ["a small scroll", () => {
      buttons()[0]!.getBoundingClientRect = () => ({ top: 24 }) as DOMRect;
      document.dispatchEvent(new Event("scroll"));
    }],
  ])("still opens after %s", async (_, meanwhile) => {
    early(completed());
    press();
    meanwhile();
    await start(completed());
    expect(opened.windows).toBe(1);
  });

  it.each<[string, string, ("keydown" | "keyup" | "click")[]]>([
    ["Enter", "Enter", ["keydown", "click", "keyup"]],
    ["Space", " ", ["keydown", "keyup", "click"]],
  ])("opens for a press with %s, whose own keys do not count", async (_, key, order) => {
    early(completed());
    buttons()[0]!.focus();
    for (const type of order) {
      if (type === "click") press();
      else buttons()[0]!.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true }));
    }
    await start(completed());
    expect(opened.windows).toBe(1);
  });

  it("opens once when React starts the button during the press itself", async () => {
    early(confirmed());
    let before = -1;
    await act(async () => {
      root = hydrateRoot(box, confirmed());
      press();
      before = onOpen.mock.calls.length;
    });
    await rest();
    expect(before, "React has delivered the press itself").toBe(1);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});

describe("a press on a working button", () => {
  let show: (on: boolean) => void;
  const Page = () => {
    const [on, setOn] = useState(true);
    show = setOn;
    return on ? completed() : null;
  };
  const closeAndShowAgain = async () => {
    await act(async () => { opened.close(); });
    await act(async () => { show(false); });
    await act(async () => { show(true); });
    await rest();
  };

  it("is never remembered: closed and shown again at once, no second window", async () => {
    early(h(Page));
    await start(h(Page));
    await act(async () => { press(); });
    expect(opened.windows).toBe(1);
    await closeAndShowAgain();
    expect(opened.windows).toBe(1);
  });

  it("is not remembered when something stops it on the way to its handler", async () => {
    early(completed());
    await start(completed());
    const stop = (e: Event) => e.stopPropagation();
    document.addEventListener("click", stop, true);
    press();
    document.removeEventListener("click", stop, true);
    expect(opened.windows).toBe(0);
    expect(window.keptPress!.take("visit-a")).toBe(false);
  });

  it("does not come back after a kept press was used", async () => {
    early(h(Page));
    press();
    await start(h(Page));
    expect(opened.windows).toBe(1);
    await closeAndShowAgain();
    expect(opened.windows).toBe(1);
  });

  it("forgets an early press on another button", async () => {
    early(completed("visit-b"));
    press();
    const other = document.body.appendChild(document.createElement("div"));
    const second = createRoot(other);
    await act(async () => { second.render(completed("visit-a")); });
    await act(async () => { other.querySelector("button")!.click(); });
    expect(window.keptPress!.take("visit-b")).toBe(false);
    await act(async () => { second.unmount(); });
    other.remove();
  });

  it("opens as before where the script did not run", async () => {
    delete window.keptPress;
    for (const [name, f] of added.splice(0)) window.removeEventListener(name, f, { capture: true });
    await act(async () => { root = createRoot(box); root.render(h("div", null, h(KeepPressScript), completed())); });
    await rest();
    expect(box.querySelector("script")).toBeNull();
    await act(async () => { press(); });
    expect(opened.windows).toBe(1);
  });
});
