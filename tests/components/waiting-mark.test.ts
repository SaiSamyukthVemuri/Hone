// @vitest-environment jsdom
import { act, createElement, type AnchorHTMLAttributes, type ComponentProps, type MouseEvent } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const link = vi.hoisted(() => ({ waiting: false, opened: 0 }));
// Like next/link: the caller's onClick runs first, and a prevented press opens nothing.
vi.mock("next/link", () => ({
  useLinkStatus: () => ({ pending: link.waiting }),
  default: ({ onClick, prefetch, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { prefetch?: boolean }) =>
    createElement("a", { ...rest, "data-prefetch": String(prefetch), onClick: (event: MouseEvent<HTMLAnchorElement>) => {
      onClick?.(event);
      if (event.defaultPrevented) return;
      event.preventDefault();
      link.opened += 1;
    } }),
}));
const { PendingContainerLink } = await import("@/components/pending-link");

let host: HTMLDivElement;
let root: Root;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
beforeEach(() => {
  link.waiting = false;
  link.opened = 0;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const show = (props: { waitingMarkAt?: string; onClick?: () => void }) => act(() => root.render(createElement(PendingContainerLink, { href: "/calendar/1", ...props } as ComponentProps<typeof PendingContainerLink>, "Allergies: Latex")));
const anchor = () => host.querySelector("a")!;
const press = () => act(() => anchor().click());
const mark = () => anchor().querySelector<HTMLElement>("[data-link-pending]");

describe("a link that waits beside the words", () => {
  it("lays nothing over them: a small mark stands where the caller put it", () => {
    link.waiting = true;
    show({ waitingMarkAt: "left-2 top-1" });
    expect(mark()!.classList).toContain("left-2");
    for (const el of [mark()!, ...mark()!.querySelectorAll("*")]) expect(el.getAttribute("class")).not.toMatch(/inset-0|(^|[\s:])bg-/);
    expect(anchor().querySelector('[role="status"]')!.textContent).toBe("Opening…");
  });
  it("opens once, however often it is pressed while it waits, and again when the wait is over", () => {
    show({ waitingMarkAt: "left-2 top-1" });
    press();
    link.waiting = true;
    show({ waitingMarkAt: "left-2 top-1" });
    press();
    press();
    expect(link.opened).toBe(1);
    link.waiting = false;
    show({ waitingMarkAt: "left-2 top-1" });
    press();
    expect(link.opened).toBe(2);
  });
  it("asks again on the next press when eight seconds brought no answer, and then waits anew", () => {
    const clock = vi.spyOn(performance, "now").mockReturnValue(1_000);
    show({ waitingMarkAt: "left-2 top-1" });
    press();
    link.waiting = true;
    show({ waitingMarkAt: "left-2 top-1" });
    const pressAt = (ms: number) => {
      clock.mockReturnValue(ms);
      press();
      return link.opened;
    };
    expect([pressAt(8_999), pressAt(9_000), pressAt(9_001), pressAt(16_999), pressAt(17_000)]).toEqual([1, 2, 2, 2, 3]);
    clock.mockRestore();
  });
  it("is not fetched ahead, because Next answers a second press from that copy and never asks again", () => {
    show({ waitingMarkAt: "left-0" });
    expect(anchor().dataset.prefetch).toBe("false");
    show({});
    expect(anchor().dataset.prefetch).toBe("undefined");
  });
  it("still tells the caller about each press", () => {
    const onClick = vi.fn();
    show({ waitingMarkAt: "left-2 top-1", onClick });
    press();
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

describe("every other container link", () => {
  it("keeps its layer over the whole link", () => {
    link.waiting = true;
    show({});
    expect(mark()!.className).toMatch(/inset-0.*bg-white\/60/);
  });
});