import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { hasDayView, isInitialCalendarEntry, isTeamCalendar } from "@/app/(app)/calendar/initial-view";
const PAGE = readFileSync("app/(app)/calendar/page.tsx", "utf8");
describe("what counts as the initial entry", () => {
  it("is a bare /calendar", () => {
    expect(isInitialCalendarEntry({})).toBe(true);
  });
  it.each([
    [{ view: "week" }],
    [{ view: "day" }],
    [{ view: "month" }],
    [{ view: "garbage" }],
    [{ day: "2026-10-26" }],
    [{ week: "2026-10-25" }],
    [{ month: "2026-10-01" }],
    [{ view: "week", week: "2026-10-25", day: "2026-10-26" }],
  ])("is NOT an initial entry with %j (an explicit choice keeps its meaning)", (params) => {
    expect(isInitialCalendarEntry(params)).toBe(false);
  });
});
describe("what counts as a team calendar", () => {
  const two = [{ id: "a" }, { id: "b" }];
  it("needs capacity on AND more than one active practitioner", () => {
    expect(isTeamCalendar(true, two)).toBe(true);
    expect(isTeamCalendar(true, [{ id: "a" }])).toBe(false);
    expect(isTeamCalendar(true, [])).toBe(false);
    expect(isTeamCalendar(false, two)).toBe(false);
  });
});
describe("who has a Day view at all (HON-48, Sam 4 Dec: the main studio Calendar offers Day)", () => {
  const one = [{ id: "a" }];
  const many = [{ id: "a" }, { id: "b" }];
  it("any studio with at least one active practitioner, capacity on or off", () => {
    expect(hasDayView(one)).toBe(true);
    expect(hasDayView(many)).toBe(true);
  });
  it("a capacity-off studio with several practitioners is offered Day too (the staging case that showed only Week and Month)", () => {
    expect(hasDayView.length).toBe(1);
    expect(hasDayView(many)).toBe(true);
  });
  it("a studio with no active practitioner has no day to show", () => {
    expect(hasDayView([])).toBe(false);
  });
  it("does not change which studios OPEN on the Day view", () => {
    expect(isTeamCalendar(true, one)).toBe(false);
    expect(isTeamCalendar(false, one)).toBe(false);
  });
});
describe("the page applies the rule to the initial entry only", () => {
  it("no capacity-off studio ever runs the extra practitioner read", () => {
    expect(PAGE).not.toMatch(/isInitialCalendarEntry\(params\)\) \{/);
  });
  it("every other in-page link already carries a parameter, so none re-enters the default", () => {
    const hrefs = [...PAGE.matchAll(/(?:weekHref|monthHref|dayHref|prevHref|todayHref|nextHref)=\{?(?:withSelection\()?[`"]([^`"]+)[`"]/g)].map((m) => m[1]);
    expect(hrefs.length).toBeGreaterThan(8);
    for (const h of hrefs) expect(h, h).toMatch(/^\/calendar\?/);
  });
  it("permissions are not read here: no role or owner check decides the initial view", () => {
    const block = PAGE.slice(PAGE.indexOf("HON-48 (Sam decision 17)"), PAGE.indexOf("The week view continues"));
    expect(block).not.toMatch(/isOwner|role|practitioner\./);
  });
});
describe("e2e specs on a team studio never rely on the bare /calendar default", () => {
  const BARE_CALENDAR = /(?:goto|waitForURL)\(\s*["'`]\/calendar["'`]\s*[,)]/;
  const files = readdirSync("e2e").filter((f) => f.endsWith(".spec.ts"));
  it("finds the specs it is meant to police", () => {
    expect(files.length).toBeGreaterThan(90);
    const team = files.filter((f) => {
      const src = readFileSync(`e2e/${f}`, "utf8");
      return /setStudioCapacityEnabled\([^)]*true/.test(src) && /seedE2eMember|seedFettStudio/.test(src);
    });
    expect(team).toEqual(expect.arrayContaining(["team-day-view.spec.ts", "practitioner-quick-book-studio-b.spec.ts"]));
  });
  it("a spec that enables capacity and seeds practitioners has no bare /calendar navigation, except team-day-view and calendar-own-first", () => {
    const offenders: string[] = [];
    for (const f of files) {
      if (f === "team-day-view.spec.ts") continue;
      if (f === "calendar-own-first.spec.ts") continue;
      const src = readFileSync(`e2e/${f}`, "utf8");
      const team = /setStudioCapacityEnabled\([^)]*true/.test(src) && /seedE2eMember|seedFettStudio/.test(src);
      if (team && BARE_CALENDAR.test(src)) offenders.push(f);
    }
    expect(offenders, "name the view: /calendar?view=week (or view=day)").toEqual([]);
  });
  it("the guard sees the pre-fix shape", () => {
    expect(BARE_CALENDAR.test('  await page.goto("/calendar");')).toBe(true);
    expect(BARE_CALENDAR.test('  await page.goto("/calendar?view=week");')).toBe(false);
    expect(BARE_CALENDAR.test("await ipadPage.goto(`/calendar`);")).toBe(true);
  });
});
