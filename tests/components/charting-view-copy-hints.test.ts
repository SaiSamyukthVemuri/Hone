import { readFileSync } from "node:fs";
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ChartingViewContext } from "@/components/charting-view-context";
import { NewViewHint } from "@/components/charting-view-context";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});
function mount(view: "current" | "new" | null, child: ReturnType<typeof createElement>) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const el = view === null ? child : createElement(ChartingViewContext.Provider, { value: { view, setView: () => undefined, notice: null } }, child);
  act(() => root!.render(el));
  return host;
}
describe("NewViewHint", () => {
  const hint = () => createElement(NewViewHint, { testId: "h", children: "Blank stays blank." });
  it("renders its text in New view", () => {
    expect(mount("new", hint()).querySelector('[data-testid="h"]')?.textContent).toBe("Blank stays blank.");
  });
  it("renders nothing in Current view", () => {
    expect(mount("current", hint()).querySelector('[data-testid="h"]')).toBeNull();
  });
  it("renders nothing outside the switch (every other page and bare form)", () => {
    expect(mount(null, hint()).querySelector('[data-testid="h"]')).toBeNull();
  });
});
describe("the New view subtitle", () => {
  const page = readFileSync("app/(app)/clients/[id]/sessions/[sessionId]/page.tsx", "utf8");
  it("is gone: the approved V11 header carries the visit line and status badges instead", () => {
    expect(page).not.toContain("new-view-subtitle");
    expect(page).toContain("styles.eyebrow");
    expect(page).toContain('<VisitStateStrip states={states} placement="header" />');
  });
});
