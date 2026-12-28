// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { PhotoMarks } from "@/app/(app)/clients/[id]/images/PhotoMarks";

vi.mock("@/app/(app)/clients/[id]/images/PhotoDrawing", () => ({
  default: ({ boxes }: { boxes: unknown[] }) => createElement("output", null, JSON.stringify(boxes)),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("keeps the photo mounted and never transfers marks to a different photo", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const render = (key: string) => act(async () => {
    root.render(createElement(PhotoMarks, { key }, createElement("img", { alt: "Synthetic photo" })));
  });
  const button = (text: string) => Array.from(host.querySelectorAll("button")).find(b => b.textContent === text)!;
  const click = (text: string) => act(async () => button(text).click());
  const press = (key: string, shiftKey = false) => act(async () => {
    host.querySelector('[role="group"]')!.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key, shiftKey }));
  });
  const boxes = () => JSON.parse(host.querySelector("output")!.textContent!);
  await render("first");
  const image = host.querySelector("img");
  await click("Mark treatment areas");
  await press("Enter");
  await press("ArrowRight");
  await press("ArrowDown", true);
  expect(boxes()[0].x).toBeCloseTo(.46);
  expect(boxes()[0].height).toBeCloseTo(.14);
  await click("Undo mark");
  expect(boxes()).toEqual([]);
  await press("Enter");
  await click("Discard marks");
  expect(host.querySelector("img")).toBe(image);
  await click("Mark treatment areas");
  expect(boxes()).toEqual([]);
  await press("Enter");
  await render("second");
  expect(host.querySelector("output")).toBeNull();
  await click("Mark treatment areas");
  expect(boxes()).toEqual([]);
  act(() => root.unmount());
});
