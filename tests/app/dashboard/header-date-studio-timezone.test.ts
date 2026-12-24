import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const page = readFileSync("app/(app)/dashboard/page.tsx", "utf8");
describe("the date on the dashboard is the studio's day", () => {
  it("never formats the device clock", () => {
    expect(page).not.toMatch(/<FormattedToday\b/);
    expect(page).not.toMatch(/from "@\/components\/formatted-date-time"/);
  });
  it("stands once, beside the day buttons, and comes from today in the studio timezone", () => {
    expect(page).toMatch(/const todayLocal = todayInTz\(studio\.timezone\);/);
    expect(page).toMatch(/dateLabel=\{daySubLabel\(selectedDayLocal, todayLocal\)/);
    expect(page).not.toMatch(/localWeekdayDate|<SectionLabel/);
  });
});
