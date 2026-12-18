import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
const ROOT = path.resolve(__dirname, "../../..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");
const TTT = read("components/treatment-time-card.tsx");
const TIMELINE = read("components/client-appointment-timeline.tsx");
const CLIENT_PAGE = read("app/(app)/clients/[id]/page.tsx");
// The Sessions tab body moved from page.tsx into SessionsTab; page.tsx mounts it.
const SESSIONS_TAB = read("app/(app)/clients/[id]/_profile/tabs/SessionsTab.tsx");
const SESSION_PAGE = read("app/(app)/clients/[id]/sessions/[sessionId]/page.tsx");
const INFO_CARD = read("components/session-performer-line.tsx");
const ATTACHMENT = read("components/treatment-plan-attachment.tsx");
const BIRTHDAY_CARD = read("components/client-birthday-card.tsx");
const CALENDAR_PAGE = read("app/(app)/calendar/page.tsx");
const DAY_COLUMN = read("app/(app)/calendar/DayColumn.tsx");
describe("2. treatment time tracker, not a goal surface", () => {
  it("retitled with tracker copy and a pointer to Treatment Plans", () => {
    expect(TTT).toMatch(/Total electrolysis treatment time/);
    expect(TTT).toMatch(/Time tracked from charted sessions/);
    expect(TTT).toMatch(/Treatment goals live in\s*\n?\s*Treatment Plans/);
  });
  it("goal-setting UI hides unless a goal already exists", () => {
    expect(TTT).toMatch(/\{goal && \(\s*\n?\s*<GoalSection/);
  });
});
describe("3 + 4. collapsible session groups", () => {
  it("only Needs charting is expanded by default", () => {
    expect(TIMELINE).toMatch(
      /const openByDefault = group\.key === "needsCharting";/,
    );
    expect(TIMELINE).toMatch(/<details open=\{openByDefault\}/);
  });
  it("cancelled and no-shows merge into one labeled group", () => {
    expect(TIMELINE).toMatch(/Cancelled and no-shows/);
    expect(TIMELINE).toMatch(
      /cancelledGroup\.rows\.push\(\.\.\.noShowGroup\.rows\);/,
    );
  });
  it("charted appointments and walk-ins share the treatment timeline", () => {
    for (const src of [CLIENT_PAGE, SESSIONS_TAB]) {
      expect(src).not.toMatch(/>All sessions</);
      expect(src).not.toMatch(/>\s*Session history/);
    }
    expect(SESSIONS_TAB).toMatch(/timeline\.rows\.map\(\(row\) => <TreatmentRow/);
    expect(CLIENT_PAGE).toMatch(/planSessionTimeline\(sessions, appointmentTimeline, visitNowMs, sp\.sessions_page\)/);
  });
});
describe("7 + 8. plan card and price wording", () => {
  it("attached state is detach-only; the banner carries plan identity", () => {
    expect(ATTACHMENT).toMatch(/Detach from this plan/);
    expect(ATTACHMENT).not.toMatch(/Treatment plan:<\/span>/);
  });
  it("the redundant session-number line hides when a plan is attached", () => {
    expect(SESSION_PAGE).toMatch(/\{runningTotal && !attachedPlan && \(/);
  });
  it("PR #198: the price block left the session header entirely", () => {
    expect(INFO_CARD).not.toMatch(/Price paid/);
    expect(INFO_CARD).not.toMatch(/Add session price/);
    expect(SESSIONS_TAB).toMatch(/Recorded session price <span[^>]*>\{recordedPrice\}/);
    expect(SESSIONS_TAB).toMatch(/isOwner && session\?\.price_paid_cents != null/);
    expect(CLIENT_PAGE).toMatch(/<SessionsTab[\s\S]*?formatPrice=\{formatPrice\}/);
    expect(CLIENT_PAGE).not.toMatch(/\)\} paid`/);
    expect(SESSIONS_TAB).not.toMatch(/\)\} paid`/);
  });
});
describe("11. birthday year", () => {
  it("the row still surfaces a stored real year (PR #199: display-only row; editing via the edit page)", () => {
    expect(BIRTHDAY_CARD).toMatch(/realYear/);
    expect(BIRTHDAY_CARD).toMatch(/storedYear >= 1900/);
  });
  it("display shows the year only when a real year exists", () => {
    expect(BIRTHDAY_CARD).toMatch(/\{realYear \? `, \$\{realYear\}` : ""\}/);
  });
});
describe("13. calendar today contrast", () => {
  it("today's header uses a stronger tint plus an accent bar", () => {
    expect(CALENDAR_PAGE).toMatch(/border-t-\[3px\] border-t-sky-600 bg-sky-200/);
  });
  it("today's column wash is stronger than the old 50/70 tint", () => {
    // The column frame (today wash included) moved, unchanged, into the shared grid that DayColumn renders through.
    const FRAME = read("components/calendar/time-grid.tsx");
    expect(DAY_COLUMN).toMatch(/<CalendarColumnFrame\b/);
    expect(FRAME).toMatch(/bg-sky-200\/60 dark:bg-sky-900\/40/);
    expect(FRAME).not.toMatch(/bg-sky-50\/70/);
    expect(DAY_COLUMN).not.toMatch(/bg-sky-50\/70/);
  });
});
describe("9 + back-nav regressions hold", () => {
  it("For next visit heading replaces Plan for next visit", () => {
    expect(SESSION_PAGE).toMatch(/>For next visit</);
    expect(SESSION_PAGE).not.toMatch(/>Plan for next visit</);
  });
});
