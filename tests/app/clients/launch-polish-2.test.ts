import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

// PR #194. Pins for Chloe's launch-polish round 2: treatment time
// tracker framing, collapsible session groups, shared last-session
// summary, copy-from-last-session, price wording, allergies-first
// overview, birthday year, calendar today contrast.

const ROOT = path.resolve(__dirname, "../../..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

const TTT = read("components/treatment-time-card.tsx");
const TIMELINE = read("components/client-appointment-timeline.tsx");
const CLIENT_PAGE = read("app/(app)/clients/[id]/page.tsx");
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

  it("history is unified (PR #197): timeline History group + walk-in fallback only", () => {
    // "Charted" and "Session history" merged; the appointment
    // timeline's History group is the single history surface.
    expect(CLIENT_PAGE).not.toMatch(/>All sessions</);
    expect(CLIENT_PAGE).not.toMatch(/>\s*Session history/);
    expect(CLIENT_PAGE).toMatch(/Sessions without an appointment/);
    expect(CLIENT_PAGE).toMatch(/sess\.appointment_id == null/);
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
    expect(CLIENT_PAGE).toMatch(/Session price \$\{formatPrice/);
    expect(CLIENT_PAGE).not.toMatch(/\)\} paid`/);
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
    expect(DAY_COLUMN).toMatch(/bg-sky-200\/60 dark:bg-sky-900\/40/);
    expect(DAY_COLUMN).not.toMatch(/bg-sky-50\/70/);
  });
});

describe("9 + back-nav regressions hold", () => {
  it("For next visit heading replaces Plan for next visit", () => {
    expect(SESSION_PAGE).toMatch(/>For next visit</);
    expect(SESSION_PAGE).not.toMatch(/>Plan for next visit</);
  });
});
