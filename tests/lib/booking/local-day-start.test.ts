import { describe, expect, it, vi } from "vitest";

import { addDays, localDateString, localDayStartUtc, utcInstantFromLocal } from "@/lib/booking/tz";

vi.setConfig({ testTimeout: 120_000 });

const MIN = 60_000;

// Every day of 2026 and 2027 on which the zone's UTC offset changes, with the days either side.
function changeDays(tz: string): string[] {
  const days = new Set<string>();
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  let prev = f.format(Date.UTC(2026, 0, 1, 12));
  for (let t = Date.UTC(2026, 0, 2, 12); t < Date.UTC(2028, 0, 1); t += 24 * 60 * MIN) {
    const o = f.format(t);
    if (o !== prev) {
      const day = localDateString(new Date(t), tz);
      for (const k of [-2, -1, 0, 1]) days.add(addDays(day, k));
    }
    prev = o;
  }
  return [...days];
}

describe("localDayStartUtc", () => {
  it("is local midnight on an ordinary day, the same instant utcInstantFromLocal gives", () => {
    for (const tz of ["America/Toronto", "America/Vancouver", "Europe/London", "Asia/Kolkata", "UTC"]) {
      expect(localDayStartUtc("2027-06-15", tz).toISOString()).toBe(utcInstantFromLocal("2027-06-15", "00:00", tz).toISOString());
    }
  });

  it("starts a day whose midnight is skipped at its first existing instant", () => {
    expect(localDayStartUtc("2026-09-06", "America/Santiago").toISOString()).toBe("2026-09-06T04:00:00.000Z");
    expect(localDayStartUtc("2026-03-08", "America/Havana").toISOString()).toBe("2026-03-08T05:00:00.000Z");
  });

  it("starts a day whose midnight happens twice at the first midnight", () => {
    expect(localDayStartUtc("2026-10-25", "Atlantic/Azores").toISOString()).toBe("2026-10-25T00:00:00.000Z");
    expect(localDayStartUtc("2026-11-01", "America/Havana").toISOString()).toBe("2026-11-01T04:00:00.000Z");
  });

  it("in every zone, on every clock-change day of 2026 and 2027, the day starts on that date and the minute before is the previous date", () => {
    let checked = 0;
    for (const tz of Intl.supportedValuesOf("timeZone")) {
      for (const day of changeDays(tz)) {
        const start = localDayStartUtc(day, tz).getTime();
        expect(localDateString(new Date(start), tz), `${tz} ${day}`).toBe(day);
        expect(localDateString(new Date(start - MIN), tz), `${tz} ${day}`).toBe(addDays(day, -1));
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(500);
  });
});
