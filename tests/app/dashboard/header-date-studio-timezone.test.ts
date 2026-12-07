import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The Dashboard header's date line used to be <FormattedToday>, a client component that formats the VIEWER'S device clock. The
// "Today" card under it is the studio's calendar day. On one screen they could name two different days (a studio in Toronto
// opened on a UTC device at 22:17 read "Wednesday, December 2" over "Today Tuesday, December 1"). The header now reads the same
// studio-zone instant the rest of the page uses.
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
