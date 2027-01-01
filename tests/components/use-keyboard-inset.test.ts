// @vitest-environment jsdom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useKeyboardInset } from "@/components/use-keyboard-inset";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const viewport = Object.assign(new EventTarget(), { height: 800, offsetTop: 0, scale: 1 });
const scrollBy = vi.fn();
let root: ReturnType<typeof createRoot>;
let host: HTMLElement;

function Form() {
  useKeyboardInset();
  return h("form", null, h("input", { id: "first" }), h("input", { id: "next" }), h("p", { id: "message", "data-save-message": "" }), h("button", { id: "save", type: "button" }, "Save"));
}
const at = (id: string, top: number) => {
  document.getElementById(id)!.getBoundingClientRect = () => ({ top, bottom: top + 44 }) as DOMRect;
};
const focus = (id: string) => act(async () => {
  document.getElementById(id)!.focus();
  await new Promise((r) => requestAnimationFrame(r));
});
const keyboard = (height: number) => act(async () => {
  viewport.height = height;
  viewport.dispatchEvent(new Event("resize"));
});

beforeEach(async () => {
  vi.stubGlobal("visualViewport", viewport);
  vi.stubGlobal("innerHeight", 800);
  vi.stubGlobal("scrollBy", scrollBy);
  viewport.height = 800;
  scrollBy.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(h(Form)));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("the save row above a phone keyboard", () => {
  it("lifts the field in focus above the save row when the keyboard opens", async () => {
    at("first", 600);
    await focus("first");
    expect(scrollBy).not.toHaveBeenCalled();
    await keyboard(500);
    expect(document.documentElement.hasAttribute("data-keyboard-open")).toBe(true);
    expect(scrollBy).toHaveBeenCalledWith(0, 600 + 44 - (500 - 72));
  });

  it("also clears the message that stands on the save row", async () => {
    Object.defineProperty(document.getElementById("message")!, "offsetHeight", { value: 38 });
    at("first", 380);
    await focus("first");
    await keyboard(500);
    expect(scrollBy).toHaveBeenCalledWith(0, 380 + 44 - (500 - 72 - 38));
  });

  it("does the same for the next field while the keyboard stays open, and leaves a visible one alone", async () => {
    at("first", 100);
    at("next", 470);
    await focus("first");
    await keyboard(500);
    expect(scrollBy).not.toHaveBeenCalled();
    await focus("next");
    expect(scrollBy).toHaveBeenCalledWith(0, 470 + 44 - (500 - 72));
    scrollBy.mockReset();
    await focus("first");
    await focus("save");
    expect(scrollBy).not.toHaveBeenCalled();
  });
});
