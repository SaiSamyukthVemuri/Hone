import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { RowLastTreatment } from "@/app/(app)/dashboard/row-safety-lines";
import { openByDefault } from "@/lib/dashboard/today-list";
const html = (summary: string | null) => renderToStaticMarkup(createElement(RowLastTreatment, { summary }));
describe("the Last treatment line opens the details of a visit", () => {
  it("paints nothing when there is no previous treatment (a silent absence is not a claim)", () => {
    expect(html(null)).toBe("");
  });
  it("is written in full, wrapped and never cut", () => {
    const long = "Oct 7 · electrolysis · chin, upper lip and both sides of the neck · 45 min";
    expect(html(long)).toContain(long);
    expect(html(long)).toContain("whitespace-pre-wrap break-words");
  });
  it("comes before the button that loads the whole last visit", () => {
    const row = readFileSync("app/(app)/dashboard/appointment-row.tsx", "utf8");
    expect(row.indexOf("<RowLastTreatment")).toBeGreaterThan(row.indexOf('testId="today-row-details"'));
    expect(row.indexOf("<RowLastTreatment")).toBeLessThan(row.indexOf("<DashboardTreatmentMemory"));
  });
  it("needs no press in Detailed", () => {
    expect(openByDefault({ status: "confirmed", isMine: false, isCurrent: false }, "detailed")).toBe(true);
  });
});
