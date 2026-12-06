import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CalendarMiniMonth } from "@/app/(app)/calendar/CalendarMiniMonth";
const SIDEBAR = readFileSync("app/(app)/calendar/CalendarSidebar.tsx", "utf8");
describe("the mini calendar", () => {
  const html = (view: "day" | "week" | "month", selectionParam?: string) =>
    renderToStaticMarkup(createElement(CalendarMiniMonth, { anchorDate: "2026-11-08", selectedDate: "2026-11-08", today: "2026-10-31", view, selectionParam }));
  it("shows the month of the anchor date with 42 day links, the anchor marked and today distinguishable", () => {
    const h = html("day");
    expect(h).toContain('data-testid="calendar-mini-month"');
    expect(h).toContain("November 2026");
    expect([...h.matchAll(/data-testid="calendar-mini-day"/g)].length).toBe(42);
    expect(h).toMatch(/data-date="2026-11-08"[^>]*aria-current="date"|aria-current="date"[^>]*data-date="2026-11-08"/);
    expect(h).toContain('data-testid="calendar-mini-prev"');
    expect(h).toContain('data-testid="calendar-mini-next"');
  });
  it("a date navigates the current view to it and keeps the selection", () => {
    expect(html("day", "p1,p2")).toContain('href="/calendar?view=day&amp;day=2026-11-18&amp;people=p1%2Cp2"');
    expect(html("week")).toContain('href="/calendar?view=week&amp;day=2026-11-18"');
    expect(html("month", "none")).toContain('href="/calendar?view=month&amp;month=2026-11-01&amp;day=2026-11-18&amp;people=none"');
  });
});
describe("mini calendar: today vs selected, Today action", () => {
  const mini = (over: { anchorDate?: string; selectedDate?: string | null; today?: string; view?: "day" | "week" | "month"; selectionParam?: string }) =>
    renderToStaticMarkup(createElement(CalendarMiniMonth, { anchorDate: "2026-11-08", selectedDate: "2026-11-08", today: "2026-10-31", view: "day", selectionParam: undefined, ...over }));
  const cell = (h: string, date: string) => h.match(new RegExp(`<a[^>]*data-date="${date}"[^>]*>`))?.[0] ?? "";
  it("selected and today are two states on different days", () => {
    const h = mini({ anchorDate: "2026-10-31", selectedDate: "2026-10-20" });
    expect(cell(h, "2026-10-20")).toContain('data-mini-selected="true"');
    expect(cell(h, "2026-10-20")).not.toContain("data-mini-today");
    expect(cell(h, "2026-10-31")).toContain('data-mini-today="true"');
    expect(cell(h, "2026-10-31")).not.toContain("data-mini-selected");
  });
  it("both can apply to one day", () => {
    const c = cell(mini({ anchorDate: "2026-10-31", selectedDate: "2026-10-31" }), "2026-10-31");
    expect(c).toContain('data-mini-today="true"');
    expect(c).toContain('data-mini-selected="true"');
    expect(c).toContain("today, selected");
  });
  it("Month has no single selected date: nothing is marked selected", () => {
    expect(mini({ view: "month", selectedDate: null })).not.toContain("data-mini-selected");
  });
  it("the Today action goes to today in the current view and keeps the selection", () => {
    const today = (view: "day" | "week" | "month", selectionParam?: string) =>
      mini({ view, selectionParam }).match(/<a[^>]*data-testid="calendar-mini-today"[^>]*>/)?.[0] ?? "";
    expect(today("day")).toContain('href="/calendar?view=day&amp;day=2026-10-31"');
    expect(today("week", "p1")).toContain('href="/calendar?view=week&amp;day=2026-10-31&amp;people=p1"');
    expect(today("month")).toContain('href="/calendar?view=month&amp;month=2026-10-01&amp;day=2026-10-31"');
  });
});
describe("selection and date stay in step on mobile and across navigation (Codex P2 follow-ups)", () => {
  const MOBILE_VIEW = readFileSync("app/(app)/calendar/CalendarMobileDayView.tsx", "utf8");
  const MINI = readFileSync("app/(app)/calendar/CalendarMiniMonth.tsx", "utf8");
  it("every URL the mobile day view pushes carries the practitioner selection", () => {
    const pushes = [...MOBILE_VIEW.matchAll(/router\.push\(([^;]*)\);/g)].map((m) => m[1]);
    expect(pushes.length).toBe(3);
    for (const p of pushes) expect(p, p).toMatch(/^withDashboardRebook\(withSelection\(.*selectionParam\), rebook\)$/);
  });
  it("the mobile timeline follows the server date when a mini-calendar pick changes it, and ignores strip taps", () => {
    expect(MOBILE_VIEW).toMatch(/const \[seenInitialDate, setSeenInitialDate\] = useState\(initialDate\)/);
    expect(MOBILE_VIEW).toMatch(/if \(seenInitialDate !== initialDate\) \{\s*setSeenInitialDate\(initialDate\);\s*setSelectedDate\(initialDate\);/);
    expect(MOBILE_VIEW).toMatch(/onClick=\{\(\) => setSelectedDate\(d\.date\)\}/);
  });
  it("the mini calendar follows its anchor when the page navigates, and keeps independent month browsing between navigations", () => {
    expect(MINI).toMatch(/const \[seenAnchor, setSeenAnchor\] = useState\(anchorDate\)/);
    expect(MINI).toMatch(/if \(seenAnchor !== anchorDate\) \{\s*setSeenAnchor\(anchorDate\);\s*setShown\(anchorDate\);/);
    expect(MINI).toMatch(/onClick=\{\(\) => setShown\(firstOfPreviousMonthString\(shown\)\)\}/);
  });
});
describe("Insurance Y2 and Y7 follow-ups", () => {
  const MOBILE = readFileSync("app/(app)/calendar/CalendarMobileDayView.tsx", "utf8");
  const MINI_SRC = readFileSync("app/(app)/calendar/CalendarMiniMonth.tsx", "utf8");
  const SIDEBAR = readFileSync("app/(app)/calendar/CalendarSidebar.tsx", "utf8");
  it("Y2: every mini-calendar pick is announced and the mobile view resets to a date in its week", () => {
    expect((MINI_SRC.match(/announceMiniPick\(/g) ?? []).length).toBe(2);
    expect(MOBILE).toMatch(/addEventListener\(MINI_PICK_EVENT, onPick\)/);
    expect(MOBILE).toMatch(/removeEventListener\(MINI_PICK_EVENT, onPick\)/);
    expect(MOBILE).toMatch(/days\.some\(\(d\) => d\.date === date\)\) setSelectedDate\(date\)/);
  });
  it("HON-69: a mini-calendar pick never scrolls the page (every link is scroll={false})", () => {
    const links = MINI_SRC.match(/<Link\b[\s\S]*?>/g) ?? [];
    expect(links.length).toBe(2);
    for (const l of links) expect(l, l).toMatch(/scroll=\{false\}/);
  });
});
