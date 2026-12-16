import { describe, expect, it } from "vitest";
import { parseNewStudioInput } from "@/lib/studios/new-studio";
import { calendarLoadRange } from "@/lib/calendar/calendar-load-range";
import { formatTimeForStudio, localDateString } from "@/lib/booking/tz";

function createStudio(timezone: string): string {
  const parsed = parseNewStudioInput({
    name: "Harbour Studio",
    slug: "harbour-studio",
    ownerDisplayName: "Owner",
    ownerEmail: "owner@example.test",
    timezone,
  });
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.value.timezone;
}

function within(instant: Date, range: { startUtc: Date; endUtc: Date }): boolean {
  return instant >= range.startUtc && instant < range.endUtc;
}

describe("a studio set up in Pacific/Auckland, from setup to the calendar", () => {
  const tz = createStudio("Pacific/Auckland");
  const appointment = new Date("2026-12-14T21:30:00.000Z");

  it("stores the zone the owner chose, not a default", () => {
    expect(tz).toBe("Pacific/Auckland");
  });

  it("shows the booking at the studio's local date and clock time", () => {
    expect(localDateString(appointment, tz)).toBe("2026-12-15");
    expect(formatTimeForStudio(appointment, tz, "12h")).toBe("10:30 AM");
    expect(formatTimeForStudio(appointment, tz, "24h")).toBe("10:30");
    expect(localDateString(appointment, "America/Toronto")).toBe("2026-12-14");
    expect(formatTimeForStudio(appointment, "America/Toronto", "12h")).toBe("4:30 PM");
  });

  it("puts the booking in the studio's local day, not the UTC or Toronto day", () => {
    const day = calendarLoadRange("day", "2026-12-15", tz);
    expect(day.startUtc.toISOString()).toBe("2026-12-14T11:00:00.000Z");
    expect(day.endUtc.toISOString()).toBe("2026-12-15T11:00:00.000Z");
    expect(within(appointment, day)).toBe(true);
    expect(within(appointment, calendarLoadRange("day", "2026-12-14", tz))).toBe(false);
    expect(within(appointment, calendarLoadRange("day", "2026-12-15", "America/Toronto"))).toBe(false);
  });

  it("bounds the week at local midnights", () => {
    const week = calendarLoadRange("week", "2026-12-14", tz);
    expect(week.startUtc.toISOString()).toBe("2026-12-13T11:00:00.000Z");
    expect(week.endUtc.toISOString()).toBe("2026-12-20T11:00:00.000Z");
    expect(within(appointment, week)).toBe(true);
  });

  it("gives the day daylight saving ends a 25-hour span", () => {
    const day = calendarLoadRange("day", "2027-04-04", tz);
    expect(day.startUtc.toISOString()).toBe("2027-04-03T11:00:00.000Z");
    expect(day.endUtc.toISOString()).toBe("2027-04-04T12:00:00.000Z");
    expect(day.endUtc.getTime() - day.startUtc.getTime()).toBe(25 * 3_600_000);
  });
});

describe("a studio set up in Asia/Kolkata (half-hour offset)", () => {
  const tz = createStudio("Asia/Kolkata");
  const appointment = new Date("2026-12-14T18:45:00.000Z");

  it("shows the booking on the next local day at 00:15", () => {
    expect(localDateString(appointment, tz)).toBe("2026-12-15");
    expect(formatTimeForStudio(appointment, tz, "24h")).toBe("00:15");
  });

  it("starts the local day at 18:30 UTC the evening before", () => {
    const day = calendarLoadRange("day", "2026-12-15", tz);
    expect(day.startUtc.toISOString()).toBe("2026-12-14T18:30:00.000Z");
    expect(within(appointment, day)).toBe(true);
  });
});
