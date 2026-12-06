import { describe, expect, it } from "vitest";

describe("SCH-004 calendar hours are not an arbitrary practitioner's row", () => {
  it("uses the shared daily scope projection in week/mobile and month views", () => {
    expect(CAL_PAGE.match(/resolveCalendarDayAvailability\(/g)).toHaveLength(2);
    expect(CAL_PAGE).not.toMatch(/availabilityByDow\.set\(d\.day_of_week/);
    expect(CAL_PAGE).not.toMatch(/overrideByDate\.set\(o\.effective_date/);
    expect(CAL_PAGE).toContain("Hours vary by practitioner");
  });
});
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { addDays, startOfWeek, utcInstantFromLocal } from "@/lib/booking/tz";
import { DAY_LABELS, weekdayLabel } from "@/app/(app)/calendar/calendar-format";
import { monthGridDates } from "@/lib/booking/month-grid";
import { calendarLoadRange } from "@/lib/calendar/calendar-load-range";

const TZ = "America/Toronto";
const CAL_RANGE = readFileSync(join(process.cwd(), "lib/calendar/calendar-load-range.ts"), "utf8");
const CAL_PAGE = readFileSync(
  join(process.cwd(), "app/(app)/calendar/page.tsx"),
  "utf8",
);

const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
function weekdayOf(dateStr: string): string {
  return DOW[new Date(`${dateStr}T12:00:00Z`).getUTCDay()];
}
function weekDays(anchor: string): string[] {
  const ws = startOfWeek(anchor);
  return Array.from({ length: 7 }, (_, i) => addDays(ws, i));
}

describe("selected date → week start", () => {
  it("1. Sunday selected: that same Sunday is the week start", () => {
    expect(startOfWeek("2026-08-09")).toBe("2026-08-09");
    expect(weekdayOf("2026-08-09")).toBe("Sun");
  });

  it("2. Monday selected: the PREVIOUS day's Sunday", () => {
    expect(startOfWeek("2026-08-10")).toBe("2026-08-09");
    expect(weekdayOf("2026-08-10")).toBe("Mon");
  });

  it("3. Saturday selected: the previous Sunday, six days back", () => {
    expect(startOfWeek("2026-08-15")).toBe("2026-08-09");
    expect(weekdayOf("2026-08-15")).toBe("Sat");
  });

  it("the brief's worked example: Wed 2026-08-12 → Sun 2026-08-09", () => {
    expect(startOfWeek("2026-08-12")).toBe("2026-08-09");
  });

  it("every day of one week resolves to the SAME Sunday, and it is a Sunday", () => {
    const week = weekDays("2026-08-12");
    for (const d of week) {
      expect(startOfWeek(d)).toBe("2026-08-09");
    }
    expect(weekdayOf(startOfWeek("2026-08-12"))).toBe("Sun");
  });

  it("startOfWeek is idempotent (the page normalizes a ?day= twice)", () => {
    for (const d of ["2026-08-09", "2026-08-12", "2026-08-15"]) {
      expect(startOfWeek(startOfWeek(d))).toBe(startOfWeek(d));
    }
  });
});

describe("display order", () => {
  it("4. the seven visible days run Sunday → Saturday", () => {
    expect(weekDays("2026-08-12").map(weekdayOf)).toEqual([
      "Sun",
      "Mon",
      "Tue",
      "Wed",
      "Thu",
      "Fri",
      "Sat",
    ]);
  });

  it("4. the header labels are Sunday-first and index-aligned to the days", () => {
    expect([...DAY_LABELS]).toEqual([
      "Sun",
      "Mon",
      "Tue",
      "Wed",
      "Thu",
      "Fri",
      "Sat",
    ]);
    weekDays("2026-08-12").forEach((date, i) => {
      expect(weekdayLabel(i)).toBe(weekdayOf(date));
    });
  });

  it("4. the month grid's first column is also Sunday", () => {
    const cells = monthGridDates("2026-08-01");
    expect(weekdayOf(cells[0])).toBe("Sun");
    expect(cells.length % 7).toBe(0);
    for (let i = 0; i < cells.length; i += 7) {
      expect(weekdayOf(cells[i])).toBe("Sun");
    }
  });
});

describe("data range", () => {
  function range(anchor: string, tz: string) {
    const weekStart = startOfWeek(anchor);
    return {
      weekStart,
      startUtc: utcInstantFromLocal(weekStart, "00:00", tz),
      endUtc: utcInstantFromLocal(addDays(weekStart, 7), "00:00", tz),
    };
  }

  it("5. range is [Sunday 00:00 local, next Sunday 00:00 local)", () => {
    const { weekStart, startUtc, endUtc } = range("2026-08-12", TZ);
    expect(weekStart).toBe("2026-08-09");
    expect(startUtc.toISOString()).toBe("2026-08-09T04:00:00.000Z");
    expect(endUtc.toISOString()).toBe("2026-08-16T04:00:00.000Z");
    expect(weekdayOf(addDays(weekStart, 7))).toBe("Sun");
  });

  it("6. a Sunday appointment falls INSIDE the week that displays Sunday", () => {
    const { startUtc, endUtc } = range("2026-08-12", TZ);
    const sundayAppt = utcInstantFromLocal("2026-08-09", "09:00", TZ);
    expect(sundayAppt.getTime()).toBeGreaterThanOrEqual(startUtc.getTime());
    expect(sundayAppt.getTime()).toBeLessThan(endUtc.getTime());
    expect(utcInstantFromLocal("2026-08-09", "00:00", TZ).getTime()).toBe(
      startUtc.getTime(),
    );
  });

  it("7. the FOLLOWING Sunday is excluded from the prior week (half-open)", () => {
    const { endUtc } = range("2026-08-12", TZ);
    const nextSundayMidnight = utcInstantFromLocal("2026-08-16", "00:00", TZ);
    expect(nextSundayMidnight.getTime()).toBe(endUtc.getTime());
    expect(nextSundayMidnight.getTime() < endUtc.getTime()).toBe(false);
    const next = range("2026-08-16", TZ);
    expect(next.weekStart).toBe("2026-08-16");
    expect(nextSundayMidnight.getTime()).toBeGreaterThanOrEqual(
      next.startUtc.getTime(),
    );
  });

  it("consecutive weeks abut exactly: no gap, no overlap", () => {
    const a = range("2026-08-12", TZ);
    const b = range("2026-08-16", TZ);
    expect(a.endUtc.getTime()).toBe(b.startUtc.getTime());
  });
});

describe("navigation", () => {
  it("8. previous week anchors to the prior Sunday", () => {
    const weekStart = startOfWeek("2026-08-12");
    const prev = addDays(weekStart, -7);
    expect(prev).toBe("2026-08-02");
    expect(weekdayOf(prev)).toBe("Sun");
  });

  it("9. next week anchors to the following Sunday", () => {
    const weekStart = startOfWeek("2026-08-12");
    const next = addDays(weekStart, 7);
    expect(next).toBe("2026-08-16");
    expect(weekdayOf(next)).toBe("Sun");
  });

  it("no drift: 52 forward then 52 back returns to the same Sunday", () => {
    const origin = startOfWeek("2026-08-12");
    let cur = origin;
    for (let i = 0; i < 52; i++) {
      cur = addDays(cur, 7);
      expect(weekdayOf(cur)).toBe("Sun");
    }
    for (let i = 0; i < 52; i++) {
      cur = addDays(cur, -7);
      expect(weekdayOf(cur)).toBe("Sun");
    }
    expect(cur).toBe(origin);
  });

  it("10. Today resolves to the Sunday-start week CONTAINING today", () => {
    for (const today of [
      "2026-08-09", // Sun
      "2026-08-10", // Mon
      "2026-08-12", // Wed
      "2026-08-15", // Sat
    ]) {
      const ws = startOfWeek(today);
      expect(ws).toBe("2026-08-09");
      const week = Array.from({ length: 7 }, (_, i) => addDays(ws, i));
      expect(week).toContain(today);
    }
  });
});

describe("month and year boundaries", () => {
  it("11. a week spanning a month boundary stays Sunday → Saturday", () => {
    const week = weekDays("2027-02-03");
    expect(week[0]).toBe("2027-01-31");
    expect(week[6]).toBe("2027-02-06");
    expect(week.map(weekdayOf)).toEqual([...DOW]);
    expect(new Set(week.map((d) => d.slice(0, 7))).size).toBe(2);
  });

  it("12. a week spanning a YEAR boundary stays Sunday → Saturday", () => {
    const week = weekDays("2026-12-30");
    expect(week[0]).toBe("2026-12-27");
    expect(week[6]).toBe("2027-01-02");
    expect(week.map(weekdayOf)).toEqual([...DOW]);
    expect(new Set(week.map((d) => d.slice(0, 4))).size).toBe(2);
  });
});

describe("DST — local midnight boundaries, never 168 fixed hours", () => {
  const HOUR = 3_600_000;
  function elapsedHours(weekStart: string, tz: string): number {
    const s = utcInstantFromLocal(weekStart, "00:00", tz);
    const e = utcInstantFromLocal(addDays(weekStart, 7), "00:00", tz);
    return (e.getTime() - s.getTime()) / HOUR;
  }

  it("13. spring-forward week is 167 hours, and still starts Sunday local midnight", () => {
    expect(weekdayOf("2026-03-08")).toBe("Sun");
    expect(startOfWeek("2026-03-11")).toBe("2026-03-08");
    expect(elapsedHours("2026-03-08", TZ)).toBe(167);
    const s = utcInstantFromLocal("2026-03-08", "00:00", TZ);
    const e = utcInstantFromLocal("2026-03-15", "00:00", TZ);
    expect(new Date(s.getTime() + 168 * HOUR).getTime()).not.toBe(e.getTime());
  });

  it("14. fall-back week is 169 hours, and still starts Sunday local midnight", () => {
    expect(weekdayOf("2026-11-01")).toBe("Sun");
    expect(startOfWeek("2026-11-04")).toBe("2026-11-01");
    expect(elapsedHours("2026-11-01", TZ)).toBe(169);
    const s = utcInstantFromLocal("2026-11-01", "00:00", TZ);
    const e = utcInstantFromLocal("2026-11-08", "00:00", TZ);
    expect(new Date(s.getTime() + 168 * HOUR).getTime()).not.toBe(e.getTime());
  });

  it("an ordinary week is 168 hours (so 167/169 are the real exceptions)", () => {
    expect(elapsedHours("2026-08-09", TZ)).toBe(168);
  });

  it("a DST week still renders exactly seven Sunday→Saturday days", () => {
    for (const anchor of ["2026-03-11", "2026-11-04"]) {
      expect(weekDays(anchor).map(weekdayOf)).toEqual([...DOW]);
    }
  });

  it("the PAGE's end boundary is a local midnight, never start + a fixed span", () => {
    expect(CAL_PAGE).toMatch(/calendarLoadRange\("week", weekStart, studio\.timezone\)/);
    expect(CAL_RANGE).toMatch(/addDays\(anchor, 7\)/);
    expect(CAL_RANGE).toMatch(/utcInstantFromLocal\(endLocal, "00:00", timezone\)/);
    expect(CAL_PAGE).not.toMatch(/168|7 \* 24|604800|604_800/);
    expect(CAL_RANGE).not.toMatch(/168|7 \* 24|604800|604_800/);
    expect(CAL_PAGE).not.toMatch(/startUtc\.getTime\(\) \+/);
    expect(CAL_RANGE).not.toMatch(/getTime\(\) \+/);
  });

  it("the shared range helper returns Sunday→Sunday local midnight across both DST weeks", () => {
    for (const [tz, ws] of [
      ["America/Los_Angeles", "2026-03-08"],
      ["America/Los_Angeles", "2026-11-01"],
      ["Pacific/Auckland", "2026-04-05"],
    ] as const) {
      const { startUtc, endUtc } = calendarLoadRange("week", ws, tz);
      expect(startUtc.getTime()).toBe(utcInstantFromLocal(ws, "00:00", tz).getTime());
      expect(endUtc.getTime()).toBe(utcInstantFromLocal(addDays(ws, 7), "00:00", tz).getTime());
    }
  });

  it("the boundary holds in a southern-hemisphere zone too (opposite DST)", () => {
    const AKL = "Pacific/Auckland";
    for (const ws of ["2026-04-05", "2026-09-27"]) {
      expect(weekdayOf(ws)).toBe("Sun");
      const hours = elapsedHours(ws, AKL);
      expect([167, 169]).toContain(hours);
    }
  });
});

describe("calendar page wiring (source pins)", () => {
  it("the week anchor is startOfWeek, and days derive from it", () => {
    expect(CAL_PAGE).toMatch(/const weekStart = startOfWeek\(weekStartParam\)/);
    expect(CAL_PAGE).toMatch(
      /const days = Array\.from\(\{ length: 7 \}, \(_, i\) => addDays\(weekStart, i\)\)/,
    );
  });

  it("the fetch range is local midnight on weekStart → weekStart + 7", () => {
    expect(CAL_PAGE).toMatch(/calendarLoadRange\("week", weekStart, studio\.timezone\)/);
    expect(CAL_RANGE).toMatch(/utcInstantFromLocal\(anchor, "00:00", timezone\)/);
    expect(CAL_RANGE).toMatch(/addDays\(anchor, 7\)/);
    expect(CAL_PAGE).not.toMatch(/168|7 \* 24|604800/);
    expect(CAL_RANGE).not.toMatch(/168|7 \* 24|604800/);
  });

  it("navigation derives from weekStart, not from arbitrary elapsed time", () => {
    expect(CAL_PAGE).toMatch(/const prevWeek = addDays\(weekStart, -7\)/);
    expect(CAL_PAGE).toMatch(/const nextWeek = addDays\(weekStart, 7\)/);
  });

  it("both the appointment and blocked-time ranges use the same bounds", () => {
    for (const fn of [
      "getAppointmentsForRange",
      "getTimedBlocksForRange",
      "getRecurringBreakOccurrencesForRange",
    ]) {
      expect(CAL_PAGE).toMatch(
        new RegExp(`${fn}\\([\\s\\S]{0,120}?startUtc\\.toISOString\\(\\)`),
      );
    }
    expect(CAL_PAGE).toMatch(
      /getOverridesForRange\(studio\.id, weekStart, weekEnd\)/,
    );
  });

  it("15. this behaviour is calendar presentation only — booking math is untouched", () => {
    expect(CAL_PAGE).not.toMatch(/from "@\/lib\/booking\/slots"/);
    expect(CAL_PAGE).not.toMatch(/generateSlots|smartSchedul|edgePack/i);
  });
});
