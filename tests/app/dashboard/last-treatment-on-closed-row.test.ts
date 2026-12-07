import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RowSafetyLines } from "@/app/(app)/dashboard/row-safety-lines";

// HON-65 regression (Chloe, 4 Nov): the Dashboard stopped showing "Last treatment". The compact-row change (#1308) moved
// the one-line summary inside the CLOSED "Visit details" disclosure, and every dashboard e2e opens that disclosure on
// load, so nothing noticed. The one line belongs on the closed row; only the full chart stays behind the disclosure.

const html = (lastTreatment: string | null) =>
  renderToStaticMarkup(createElement(RowSafetyLines, { pinnedNotes: null, unavailable: false, caution: null, lastTreatment }));

describe("the Last treatment line is on the CLOSED row", () => {

  it("paints nothing when there is no previous treatment (a silent absence is not a claim)", () => {
    expect(html(null)).toBe("");
  });

});
