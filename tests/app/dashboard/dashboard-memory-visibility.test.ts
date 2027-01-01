import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DASHBOARD_WITH_ROWS, ROW_SRC } from "./helpers/dashboard-source";
const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
const RAW_PAGE = DASHBOARD_WITH_ROWS;
const PAGE = RAW_PAGE.split("\n")
  .filter((l) => !/^\s*\/\//.test(l))
  .join("\n")
  .replace(/\{\/\*[\s\S]*?\*\/\}/g, "");
const PREVIEWS = read("lib/dashboard/before-today-previews.ts");
const WORKFLOW = read("lib/dashboard/today-workflow.ts");
const ACTIONS = read("app/(app)/dashboard/visit-actions.tsx");
describe("nothing else on the dashboard changed", () => {
  it("pinned notes are rendered WHOLE and in full — never truncated to one line", () => {
    const SAFETY = read("app/(app)/dashboard/row-safety-lines.tsx");
    expect(PAGE).not.toMatch(/truncate\(pinnedNote/);
    expect(PAGE).toContain("pinnedNotes={appt.client ? null : pinnedNotes}");
    const editable = PAGE.indexOf("<DashboardQuickPin");
    expect(editable).toBeGreaterThan(PAGE.indexOf("</PendingContainerLink>"));
    expect(PAGE.slice(editable, PAGE.indexOf("/>", editable))).toContain("pinnedNotes=");
    const quickPin = read("app/(app)/dashboard/dashboard-quick-pin.tsx");
    expect(quickPin).toContain("<RowPinnedNotes pinnedNotes={shown}");
    expect(quickPin).toMatch(/\.\.\.pinnedNotes\.map\(/);
    expect(quickPin).not.toMatch(/pinnedNotes\.slice\(/);
    expect(SAFETY).toMatch(/pinnedNotes\.map\(/);
    expect(SAFETY).toMatch(/whitespace-pre-wrap/);
    expect(PAGE).not.toMatch(/line-clamp[^\s"']*[^\s"']*/);
    expect(SAFETY).not.toMatch(/line-clamp/);
  });
  it("the combined workflow model carries the memory notes uncapped", () => {
    expect(WORKFLOW).not.toMatch(/function truncate\(/);
    expect(WORKFLOW).not.toMatch(/\.slice\(0,|substring\(|line-clamp|…/);
    expect(WORKFLOW).toMatch(/const remember = trimmedOrNull\(input\.nextVisitNote\)/);
    expect(WORKFLOW).toMatch(/const caution = trimmedOrNull\(input\.cautionNote\)/);
  });
  it("the ONE appointment card wraps instead of clipping", () => {
    const PAGE = DASHBOARD_WITH_ROWS;
    const row = PAGE.slice(
      PAGE.indexOf("function AppointmentRow("),
      PAGE.indexOf("function AppointmentStatusPill("),
    );
    expect(row + ACTIONS).toMatch(/whitespace-pre-wrap break-words/);
    expect(row + ACTIONS).not.toMatch(/line-clamp/);
  });
  it("the preview data helper still truncates nothing (the fix is render-only)", () => {
    expect(PREVIEWS).toMatch(/rememberLine: remember,/);
    expect(PREVIEWS).toMatch(/setupLine: briefing\.latestSetupLine,/);
    expect(PREVIEWS).not.toMatch(/\.slice\(|substring\(|…/);
  });
  it("the row still grows instead of clipping (layout contract)", () => {
    const SHELL = read("app/(app)/dashboard/today-row.tsx");
    expect(PAGE).toMatch(/data-testid="today-row-summary" className="flex min-w-0 flex-wrap items-start gap-x-3 gap-y-1"/);
    expect(SHELL).toMatch(/py-2\.5 pr-4/);
    expect(SHELL).toMatch(/pl-4 hover:bg-neutral-50/);
    expect(SHELL + ROW_SRC).not.toMatch(/overflow-hidden|max-h-/);
    const actions = ACTIONS.match(/data-testid="today-row-actions" className=\{cx\("([^"]+)"/)?.[1] ?? "";
    for (const token of ["min-w-0", "flex-wrap", "items-start"]) {
      expect(actions.split(" ")).toContain(token);
    }
    expect(PAGE.indexOf("<VisitActionRow")).toBeLessThan(PAGE.indexOf('testId="today-row-details"'));
    expect(PAGE).toMatch(/<div className=\{VISIT_TEXT_WIDTH\}>/);
    expect(ACTIONS).toMatch(/VISIT_TEXT_WIDTH = "min-w-0 grow /);
  });
});
