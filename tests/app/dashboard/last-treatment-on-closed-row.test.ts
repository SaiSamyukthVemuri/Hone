import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RowSafetyLines } from "@/app/(app)/dashboard/row-safety-lines";
const html = (lastTreatment: string | null) =>
  renderToStaticMarkup(createElement(RowSafetyLines, { pinnedNotes: null, unavailable: false, caution: null, lastTreatment }));
describe("the Last treatment line is on the CLOSED row", () => {
  it("paints nothing when there is no previous treatment (a silent absence is not a claim)", () => {
    expect(html(null)).toBe("");
  });
});
