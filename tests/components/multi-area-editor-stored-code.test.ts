// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { BlockArea } from "@/lib/sessions/block-areas";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("@/components/area-picker", () => ({ AreaPicker: () => null }));
const { MultiAreaEditor } = await import("@/components/multi-area-editor");

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

it("shows a stored area code as a plain label but hands the stored code back unchanged", () => {
  const stored: BlockArea[] = [{ area: "upper_lip", laterality: "left" }];
  const onChange = vi.fn();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(createElement(MultiAreaEditor, { value: stored, onChange, idPrefix: "t" })));

  const row = host.querySelector('[data-testid="area-row-upper_lip"]')!;
  expect(row.textContent).toContain("Left Upper lip");
  expect(row.textContent).not.toContain("upper_lip");
  expect(row.querySelector("button")!.getAttribute("aria-label")).toBe("Remove Upper lip");

  const right = host.querySelector<HTMLButtonElement>('[data-testid="laterality-upper_lip-right"]')!;
  act(() => void right.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  expect(onChange).toHaveBeenCalledWith([{ area: "upper_lip", laterality: "right" }]);
  expect(stored[0].area).toBe("upper_lip");
});
