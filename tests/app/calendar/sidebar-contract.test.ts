import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CalendarMiniMonth } from "@/app/(app)/calendar/CalendarMiniMonth";

// HON-48 sidebar: the DOM hooks Team's browser spec builds on, the persistence wiring, the empty
// state and the view-only guarantee, pinned from source (there is no DOM test environment).

const SIDEBAR = readFileSync("app/(app)/calendar/CalendarSidebar.tsx", "utf8");
const PAGE = readFileSync("app/(app)/calendar/page.tsx", "utf8");

describe("DOM hooks", () => {

  it("the empty message is shown by all three views when nothing is selected", () => {
    expect([...PAGE.matchAll(/<EmptySelection \/>/g)].length).toBe(3);
    expect([...PAGE.matchAll(/sidebar\.selection\.mode === "none"/g)].length).toBe(3);
  });

  it("every view is wrapped in the sidebar with its own view name and anchor date", () => {
    expect([...PAGE.matchAll(/<CalendarSidebar\b/g)].length).toBe(3);
    for (const v of ['view="week"', 'view="month"', 'view="day"']) expect(PAGE).toContain(v);
    expect(PAGE).toContain("anchorDate={initialSelectedDate}");
    expect(PAGE).toContain("anchorDate={monthAnchor}");
    expect(PAGE).toContain("anchorDate={date}");
  });

});

describe("persistence and the URL", () => {
  it("all three sidebar sites pass the viewer's own id, and an owner passes null (everyone)", () => {
    const sites = [...PAGE.matchAll(/<CalendarSidebar[\s\S]*?>/g)].map((m) => m[0]);
    expect(sites).toHaveLength(3);
    for (const site of sites) expect(site).toMatch(/ownFirstId=\{(?:isOwner \? null : practitioner\.id|ownFirstId)\}/);
    expect(PAGE).toContain("ownFirstId: isOwner ? null : practitioner.id");
  });
  it("all three sidebar sites pass the viewer's practitioner id, so the stored choice is per viewer (Photos O4)", () => {
    const sites = [...PAGE.matchAll(/<CalendarSidebar[\s\S]*?>/g)].map((m) => m[0]);
    expect(sites).toHaveLength(3);
    for (const site of sites) expect(site).toMatch(/viewerId=\{(?:practitioner\.id|viewerId)\}/);
    expect(PAGE).toContain("viewerId: practitioner.id");
    expect(SIDEBAR).toContain("writeStoredSelection(storage, studioId, viewerId, selectionParam)");
    expect(SIDEBAR).toContain("writeStoredSelection(window.localStorage, studioId, viewerId, param)");
  });
  it("every toolbar link in all three views carries the selection", () => {
    // None of the 17 toolbar hrefs (6 per view, the week view's day link included) is a bare string.
    expect(PAGE).not.toMatch(/(?:weekHref|monthHref|prevHref|todayHref|nextHref)=\{?["`]/);
    expect(PAGE).not.toMatch(/dayHref=\{`/);
    expect([...PAGE.matchAll(/(?:weekHref|monthHref|dayHref|prevHref|todayHref|nextHref)=\{\s*(?:hasDayView|withSelection)/g)].length).toBeGreaterThanOrEqual(17);
  });
});

describe("what is shown for each selection", () => {
  it("blockouts, timed blocks and breaks are not filtered by the selection", () => {
    expect(PAGE).not.toMatch(/filterBySelection\((?:blockouts|timedBlocks|recurringOccurrences)/);
  });
});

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
});

describe("mini calendar: today vs selected, Today action", () => {
  it("marks come from the server's studio-timezone keys: the mini calendar never builds a Date", () => {
    const src = readFileSync("app/(app)/calendar/CalendarMiniMonth.tsx", "utf8").replace(/^\s*\/\/.*$/gm, "");
    expect(src).not.toMatch(/new Date\(|Date\.now|toLocale|getTimezoneOffset|Intl\./);
  });
});

describe("time insights in the sidebar", () => {
  it("all three views compute it from the loaded appointments plus boundary crossers, and pass it on", () => {
    expect([...PAGE.matchAll(/insights=\{insights\}/g)].length).toBe(3);
    expect([...PAGE.matchAll(/loadCalendarAppointments\(studio\.id, startUtc, endUtc\)/g)]).toHaveLength(3);
    expect([...PAGE.matchAll(/appointments: \[\.\.\.appointments, \.\.\.boundaryCrossers\]/g)]).toHaveLength(3);
    expect(PAGE).toContain("periodLabel: monthYearLabel(monthAnchor)");
    expect(PAGE).toContain("periodLabel: weekRangeLabel(weekStart, weekEnd)");
  });
  it("the boundary read uses the view's own query function, so it cannot widen access", () => {
    for (const path of ["lib/calendar/boundary-appointments.ts", "app/(app)/calendar/load-calendar-appointments.ts"]) {
      const src = readFileSync(path, "utf8");
      expect(src).toContain("getAppointmentsForRange(");
      expect(src).not.toMatch(/\.from\(|createClient|service_role/);
    }
  });
});

describe("selection and date stay in step on mobile and across navigation (Codex P2 follow-ups)", () => {
  const MOBILE_VIEW = readFileSync("app/(app)/calendar/CalendarMobileDayView.tsx", "utf8");
  const MINI = readFileSync("app/(app)/calendar/CalendarMiniMonth.tsx", "utf8");
  it("every URL the mobile day view pushes carries the practitioner selection", () => {
    const pushes = [...MOBILE_VIEW.matchAll(/router\.push\(([^;]*)\);/g)].map((m) => m[1]);
    expect(pushes.length).toBe(3); // prev past the week, next past the week, Today outside the week
    for (const p of pushes) expect(p, p).toMatch(/^withDashboardRebook\(withSelection\(.*selectionParam\), rebook\)$/);
  });
  it("the page hands the mobile view the selection", () => {
    expect(PAGE).toMatch(/<CalendarMobileDayView[\s\S]*?selectionParam=\{sidebar\.param\}/);
  });
  it("the mobile timeline follows the server date when a mini-calendar pick changes it, and ignores strip taps", () => {
    expect(MOBILE_VIEW).toMatch(/const \[seenInitialDate, setSeenInitialDate\] = useState\(initialDate\)/);
    expect(MOBILE_VIEW).toMatch(/if \(seenInitialDate !== initialDate\) \{\s*setSeenInitialDate\(initialDate\);\s*setSelectedDate\(initialDate\);/);
    // A strip tap sets local state only and never touches the tracked server date.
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
    expect((MINI_SRC.match(/announceMiniPick\(/g) ?? []).length).toBe(2); // Today and the day cells
    expect(MOBILE).toMatch(/addEventListener\(MINI_PICK_EVENT, onPick\)/);
    expect(MOBILE).toMatch(/removeEventListener\(MINI_PICK_EVENT, onPick\)/);
    expect(MOBILE).toMatch(/days\.some\(\(d\) => d\.date === date\)\) setSelectedDate\(date\)/);
  });
  it("Y7: the drawer takes focus when it opens and returns it to the toggle when it closes", () => {
    expect(SIDEBAR).toMatch(/if \(drawerOpen\) asideRef\.current\?\.focus\(\)/);
    expect(SIDEBAR).toMatch(/else if \(drawerWasOpen\.current\) toggleRef\.current\?\.focus\(\)/);
    expect(SIDEBAR).toMatch(/ref=\{toggleRef\}/);
    expect(SIDEBAR).toMatch(/tabIndex=\{drawerOpen && !isDesktop \? -1 : undefined\}/);
  });
  it("HON-69: a mini-calendar pick never scrolls the page (every link is scroll={false})", () => {
    const links = MINI_SRC.match(/<Link\b[\s\S]*?>/g) ?? [];
    expect(links.length).toBe(2); // Today and the day cells
    for (const l of links) expect(l, l).toMatch(/scroll=\{false\}/);
  });
});
