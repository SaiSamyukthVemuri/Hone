// QA-P11-01. A report day is the studio-local calendar day: 23 hours when the clocks go forward, 25 hours when
// they go back. Where the change skips or repeats midnight, a day starts at its first existing instant.
import { describe, expect, it } from "vitest";

import { addDays, localDateString } from "@/lib/booking/tz";
import { windowInstants } from "@/lib/business-analytics/period";

const MIN = 60_000;
const HOUR = 60 * MIN;
const window = (day: string, tz: string) => windowInstants({ startLocal: day, endLocalExclusive: addDays(day, 1) }, tz);
const hours = (w: { startUtc: string; endUtc: string }) => (Date.parse(w.endUtc) - Date.parse(w.startUtc)) / HOUR;

const MIDNIGHT_SKIPPED = [
  { tz: "America/Santiago", day: "2026-09-06" },
  { tz: "America/Havana", day: "2026-03-08" },
  { tz: "Atlantic/Azores", day: "2026-03-29" },
] as const;

describe("report windows on a day whose midnight is skipped", () => {
  it.each(MIDNIGHT_SKIPPED)("a window starting on $day in $tz starts on that local date", ({ tz, day }) => {
    const { startUtc } = windowInstants({ startLocal: day, endLocalExclusive: "2026-12-31" }, tz);
    expect(localDateString(new Date(startUtc), tz)).toBe(day);
    expect(localDateString(new Date(Date.parse(startUtc) - MIN), tz)).toBe(addDays(day, -1));
  });

  it.each(MIDNIGHT_SKIPPED)("the day before $day in $tz ends where $day starts, so the days still tile", ({ tz, day }) => {
    const prev = window(addDays(day, -1), tz);
    const cur = window(day, tz);
    expect(prev.endUtc).toBe(cur.startUtc);
    expect(localDateString(new Date(Date.parse(prev.endUtc) - MIN), tz)).toBe(addDays(day, -1));
  });

  it.each(MIDNIGHT_SKIPPED)("$day in $tz is a 23-hour day", ({ tz, day }) => {
    expect(hours(window(day, tz))).toBe(23);
  });
});

describe("report windows on a day whose midnight happens twice", () => {
  const MIDNIGHT_REPEATED = [
    { tz: "Atlantic/Azores", day: "2026-10-25" },
    { tz: "America/Havana", day: "2026-11-01" },
  ] as const;

  it.each(MIDNIGHT_REPEATED)("$day in $tz starts at the first midnight and is a 25-hour day", ({ tz, day }) => {
    const w = window(day, tz);
    expect(localDateString(new Date(Date.parse(w.startUtc) - MIN), tz)).toBe(addDays(day, -1));
    expect(hours(w)).toBe(25);
  });
});

describe("Canadian and US clock-change days", () => {
  it.each([
    { tz: "America/Toronto", day: "2026-03-08", h: 23 },
    { tz: "America/Toronto", day: "2026-11-01", h: 25 },
    { tz: "America/St_Johns", day: "2027-03-14", h: 23 },
    { tz: "America/Los_Angeles", day: "2027-11-07", h: 25 },
  ])("$day in $tz is a $h-hour day", ({ tz, day, h }) => {
    expect(hours(window(day, tz))).toBe(h);
  });

  it("ordinary zones keep their current windows on every day of 2026", () => {
    for (const tz of ["America/Toronto", "America/Vancouver", "America/St_Johns", "America/Halifax", "UTC"]) {
      for (let t = Date.UTC(2026, 0, 1, 12); t < Date.UTC(2027, 0, 1); t += 24 * HOUR) {
        const day = new Date(t).toISOString().slice(0, 10);
        const { startUtc } = windowInstants({ startLocal: day, endLocalExclusive: "2027-01-02" }, tz);
        expect(localDateString(new Date(startUtc), tz)).toBe(day);
        expect(localDateString(new Date(Date.parse(startUtc) - MIN), tz)).toBe(addDays(day, -1));
      }
    }
  });
});
