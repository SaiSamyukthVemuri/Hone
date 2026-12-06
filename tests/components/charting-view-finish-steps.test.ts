import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ChartingViewContext, NewViewOnlyStep } from "@/components/charting-view-context";
const render = (view: "current" | "new" | null) => {
  const step = createElement(NewViewOnlyStep, { n: 4, title: "Review & finish" });
  return renderToStaticMarkup(
    view === null ? step : createElement(ChartingViewContext.Provider, { value: { view, setView: () => undefined, notice: null } }, step),
  );
};
describe("NewViewOnlyStep", () => {
  it("renders the numbered step in New view", () => {
    const h = render("new");
    expect(h).toContain('data-testid="new-view-step-4"');
    expect(h).toContain("Review &amp; finish");
  });
  it("renders NOTHING in Current view, and nothing outside any switch, so Current's markup is unchanged", () => {
    expect(render("current")).toBe("");
    expect(render(null)).toBe("");
  });
});
const page = readFileSync("app/(app)/clients/[id]/sessions/[sessionId]/page.tsx", "utf8");
const at = (needle: string) => {
  const i = page.indexOf(needle);
  expect(i, needle).toBeGreaterThan(-1);
  return i;
};
