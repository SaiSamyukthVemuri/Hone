import { describe, expect, it } from "vitest";
import { addDays, isAllDayInterval, localDateString, localTimeString, utcInstantFromLocal } from "@/lib/booking/tz";

describe("skipped times within a studio day", () => {
  it.each([
    ["America/Toronto", "2026-03-08", "02:30", "2026-03-08T06:30:00.000Z", "01:30"],
    ["America/Toronto", "2027-03-14", "02:30", "2027-03-14T06:30:00.000Z", "01:30"],
    ["America/Vancouver", "2026-03-08", "02:30", "2026-03-08T09:30:00.000Z", "01:30"],
    ["Europe/London", "2027-03-28", "01:30", "2027-03-28T00:30:00.000Z", "00:30"],
    ["Australia/Sydney", "2027-10-03", "02:45", "2027-10-02T15:45:00.000Z", "01:45"],
    ["Australia/Lord_Howe", "2027-10-03", "02:15", "2027-10-02T15:15:00.000Z", "01:45"],
  ])("%s %s %s moves back by the size of the gap", (zone, day, time, utc, local) => {
    const instant = utcInstantFromLocal(day, time, zone);
    expect(instant.toISOString()).toBe(utc);
    expect(localDateString(instant, zone)).toBe(day);
    expect(localTimeString(instant, zone)).toBe(local);
  });

  it.each([
    ["America/Havana", "2027-03-14", "2027-03-14T05:00:00.000Z"],
    ["America/Santiago", "2026-09-06", "2026-09-06T04:00:00.000Z"],
  ])("%s %s starts at the first real instant if midnight does not exist", (zone, day, utc) => {
    const start = utcInstantFromLocal(day, "00:00", zone);
    const end = utcInstantFromLocal(addDays(day, 1), "00:00", zone);
    const prior = utcInstantFromLocal(addDays(day, -1), "00:00", zone);
    expect(start.toISOString()).toBe(utc);
    expect(localDateString(new Date(start.getTime() - 1), zone)).toBe(addDays(day, -1));
    expect(localDateString(start, zone)).toBe(day);
    expect(localTimeString(start, zone)).toBe("01:00");
    expect(localTimeString(utcInstantFromLocal(day, "00:30", zone), zone)).toBe("01:30");
    expect(end.getTime() - start.getTime()).toBe(23 * 3_600_000);
    expect(isAllDayInterval(prior.toISOString(), start.toISOString(), zone)).toBe(true);
    expect(isAllDayInterval(start.toISOString(), end.toISOString(), zone)).toBe(true);
    expect(isAllDayInterval(new Date(start.getTime() + 60_000).toISOString(), end.toISOString(), zone)).toBe(false);
  });

  it("keeps the Vancouver instant on 14 March 2027 across time-zone database versions", () => {
    expect(utcInstantFromLocal("2027-03-14", "02:30", "America/Vancouver").toISOString()).toBe("2027-03-14T09:30:00.000Z");
  });

  it("preserves the selected occurrence of repeated times on both sides of UTC", () => {
    expect(utcInstantFromLocal("2027-11-07", "01:30", "America/Toronto").toISOString()).toBe("2027-11-07T05:30:00.000Z");
    expect(utcInstantFromLocal("2027-04-04", "02:30", "Australia/Sydney").toISOString()).toBe("2027-04-03T16:30:00.000Z");
  });

  it("zones without daylight saving time are unaffected", () => {
    expect(utcInstantFromLocal("2027-03-14", "02:30", "America/Regina").toISOString()).toBe("2027-03-14T08:30:00.000Z");
    expect(utcInstantFromLocal("2027-03-14", "02:30", "America/Phoenix").toISOString()).toBe("2027-03-14T09:30:00.000Z");
  });
});
