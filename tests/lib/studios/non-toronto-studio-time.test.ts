import { describe, expect, it } from "vitest";
import { parseNewStudioInput } from "@/lib/studios/new-studio";
import { calendarLoadRange } from "@/lib/calendar/calendar-load-range";
import { formatTimeForStudio, localDateString } from "@/lib/booking/tz";
import { buildDaySlots } from "@/lib/booking/slots";
import { planReminderSend } from "@/lib/sms/reminder-quiet-hours";
import { windowInstants } from "@/lib/business-analytics/period";
import { studioDayKey } from "@/lib/dashboard/memory-source-labels";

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

// Sunday 14 March 2027 is the North American spring-forward. New York moves its clocks at 02:00, so that day is 23 hours
// long. British Columbia keeps UTC-7 all year from November 2026 (tzdata 2026e), so Vancouver's 14 March is an ordinary
// 24-hour day. A studio that confirmed either zone gets each surface in that zone, not the America/Toronto default.
describe.each([
  { tz: "America/New_York", nineAm: "2027-03-14T13:00:00.000Z", dayStart: "2027-03-14T05:00:00.000Z", dayEnd: "2027-03-15T04:00:00.000Z", dayHours: 23 },
  { tz: "America/Vancouver", nineAm: "2027-03-14T16:00:00.000Z", dayStart: "2027-03-14T07:00:00.000Z", dayEnd: "2027-03-15T07:00:00.000Z", dayHours: 24 },
])("a studio set up in $tz on 14 March 2027", ({ tz, nineAm, dayStart, dayEnd, dayHours }) => {
  const zone = createStudio(tz);

  it("offers the morning's booking slots at the studio's local clock times", () => {
    const slots = buildDaySlots({
      dateStr: "2027-03-14", tz: zone, duration: 60, buffer: 0, openTime: "09:00", closeTime: "12:00", reservations: [],
    });
    expect(slots.map((s) => formatTimeForStudio(new Date(s.start), zone, "24h"))).toEqual(["09:00", "10:00", "11:00"]);
    expect(slots[0].start).toBe(nineAm);
    expect(Date.parse(slots[1].start) - Date.parse(slots[0].start)).toBe(3_600_000);
  });

  it("sends the 24-hour reminder for a Sunday 10:00 visit at 10:00 on the Saturday", () => {
    const visit = Date.parse(nineAm) + 3_600_000;
    expect(formatTimeForStudio(new Date(visit), zone, "24h")).toBe("10:00");
    const plan = planReminderSend("24h", visit, zone)!;
    expect(plan.reason).toBe("in_hours");
    expect(localDateString(new Date(plan.plannedMs), zone)).toBe("2027-03-13");
    expect(formatTimeForStudio(new Date(plan.plannedMs), zone, "24h")).toBe("10:00");
    expect(visit - plan.plannedMs).toBe(dayHours * 3_600_000);
  });

  it("bounds a report's 14 March at the studio's local midnights", () => {
    const w = windowInstants({ startLocal: "2027-03-14", endLocalExclusive: "2027-03-15" }, zone);
    expect(w).toEqual({ startUtc: dayStart, endUtc: dayEnd });
    expect(Date.parse(w.endUtc) - Date.parse(w.startUtc)).toBe(dayHours * 3_600_000);
    const day = calendarLoadRange("day", "2027-03-14", zone);
    expect([day.startUtc.toISOString(), day.endUtc.toISOString()]).toEqual([dayStart, dayEnd]);
    expect(studioDayKey(new Date(Date.parse(dayEnd) - 60_000).toISOString(), zone)).toBe("2027-03-14");
    expect(studioDayKey(dayEnd, zone)).toBe("2027-03-15");
  });
});
