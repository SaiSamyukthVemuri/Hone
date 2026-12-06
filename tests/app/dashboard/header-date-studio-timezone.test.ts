import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const page = readFileSync("app/(app)/dashboard/page.tsx", "utf8");

describe("Dashboard header date is the studio's day", () => {
  it("does not format the device clock in the header", () => {
    expect(page).not.toMatch(/<FormattedToday\b/);
    expect(page).not.toMatch(/from "@\/components\/formatted-date-time"/);
  });

  it("formats the single render instant in the studio timezone", () => {
    expect(page).toMatch(/localWeekdayDate\(renderNow, studio\.timezone\)/);
  });
});
