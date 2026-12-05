import { describe, expect, it } from "vitest";
import { localWeekdayDate } from "@/lib/booking/tz";

// The Dashboard's date line must name the same day as the studio's "Today" card. Both are the studio's calendar day, so the
// line is formatted in the studio timezone, never the viewer's device zone.
describe("localWeekdayDate: the studio's calendar day, in the studio's zone", () => {
  // 03:17 UTC on 2 Dec is 22:17 on 1 Dec in Toronto (UTC-5): a device on UTC and a Toronto studio disagree about the day.
  const instant = new Date("2026-12-02T03:17:00Z");

  it("names the studio's day, not the UTC day", () => {
    expect(localWeekdayDate(instant, "America/Toronto")).toBe("Tuesday, December 1");
    expect(localWeekdayDate(instant, "UTC")).toBe("Wednesday, December 2");
  });

  it("follows the studio zone across the date line", () => {
    expect(localWeekdayDate(instant, "Pacific/Auckland")).toBe("Wednesday, December 2");
    expect(localWeekdayDate(instant, "Pacific/Honolulu")).toBe("Tuesday, December 1");
  });

  it("carries no year, matching the existing header line", () => {
    expect(localWeekdayDate(instant, "America/Toronto")).not.toMatch(/\d{4}/);
  });
});
