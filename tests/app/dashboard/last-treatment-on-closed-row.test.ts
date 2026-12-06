import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RowSafetyLines } from "@/app/(app)/dashboard/row-safety-lines";
const SUMMARY = "12 Mar 2026 · electrolysis · chin, upper lip · 25 min";
const html = (lastTreatment: string | null) =>
  renderToStaticMarkup(createElement(RowSafetyLines, { pinnedNotes: null, unavailable: false, caution: null, lastTreatment }));
describe("the Last treatment line is on the CLOSED row", () => {
  it("RowSafetyLines paints it, wrapped, as plain text (the row body is a link)", () => {
    const out = html(SUMMARY);
    expect(out).toContain('data-testid="dashboard-memory-compact"');
    expect(out).toContain("Last treatment: ");
    expect(out).toContain(SUMMARY);
    expect(out).toContain("whitespace-pre-wrap break-words");
    expect(out).not.toContain("<button");
  });
  it("paints nothing when there is no previous treatment (a silent absence is not a claim)", () => {
    expect(html(null)).toBe("");
  });
});
