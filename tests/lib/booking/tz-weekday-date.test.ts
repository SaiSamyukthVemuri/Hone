import { describe, expect, it } from "vitest";
import { localWeekdayDate } from "@/lib/booking/tz";

describe("localWeekdayDate: the studio's calendar day, in the studio's zone", () => {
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
