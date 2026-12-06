import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { resolvePeriodRange } from "@/lib/booking/reporting-period";
import {
  addDays,
  localTimeString,
  startOfWeek,
  utcInstantFromLocal,
} from "@/lib/booking/tz";

const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

function weekdayOf(dateStr: string): string {
  return DOW[new Date(`${dateStr}T12:00:00Z`).getUTCDay()];
}

function lastDayOf(r: { endLocalExclusive: string }): string {
  return addDays(r.endLocalExclusive, -1);
}

const week = (todayLocal: string) => resolvePeriodRange(todayLocal, "week");

const SUN = "2026-08-09";
const MON = "2026-08-10";
const SAT = "2026-08-15";
const NEXT_SUN = "2026-08-16";

describe("dashboard week — the anchor is Sunday", () => {
  it("the fixture dates really are the weekdays this file claims", () => {
    expect(weekdayOf(SUN)).toBe("Sun");
    expect(weekdayOf(MON)).toBe("Mon");
    expect(weekdayOf(SAT)).toBe("Sat");
    expect(weekdayOf(NEXT_SUN)).toBe("Sun");
  });

  it("SUNDAY starts a NEW week — it is the first day, not the last", () => {
    const r = week(SUN);
    expect(r.startLocal).toBe(SUN);
    expect(weekdayOf(r.startLocal)).toBe("Sun");
    expect(lastDayOf(r)).toBe(SAT);
    expect(weekdayOf(lastDayOf(r))).toBe("Sat");
  });

  it("MONDAY still includes the IMMEDIATELY PRECEDING Sunday", () => {
    const r = week(MON);
    expect(r.startLocal).toBe(SUN);
    expect(addDays(r.startLocal, 1)).toBe(MON);
  });

  it("SATURDAY belongs to the same week as that Sunday", () => {
    expect(week(SAT).startLocal).toBe(SUN);
    expect(week(SAT).startLocal).toBe(week(SUN).startLocal);
    expect(week(SAT).startLocal).toBe(week(MON).startLocal);
  });

  it("every day Sunday..Saturday resolves to the SAME week", () => {
    const starts = Array.from({ length: 7 }, (_, i) => week(addDays(SUN, i)).startLocal);
    expect(new Set(starts)).toEqual(new Set([SUN]));
  });

  it("rollover happens at the Saturday -> Sunday boundary, not Sunday -> Monday", () => {
    expect(week(SAT).startLocal).toBe(SUN);
    expect(week(NEXT_SUN).startLocal).toBe(NEXT_SUN);
    expect(week(NEXT_SUN).startLocal).not.toBe(week(SAT).startLocal);
    expect(week(MON).startLocal).toBe(week(SUN).startLocal);
  });

  it("the range is exactly 7 days, half-open [start, end)", () => {
    for (const d of [SUN, MON, SAT]) {
      const r = week(d);
      expect(r.endLocalExclusive).toBe(addDays(r.startLocal, 7));
      expect(weekdayOf(r.endLocalExclusive)).toBe("Sun");
    }
  });

  it("the label is unchanged", () => {
    expect(week(MON).label).toBe("this week");
  });
});

describe("dashboard week — boundaries that are not week boundaries", () => {
  it("crosses a MONTH boundary without truncating to the 1st", () => {
    expect(weekdayOf("2026-09-01")).toBe("Tue");
    const r = week("2026-09-01");
    expect(r.startLocal).toBe("2026-08-30");
    expect(weekdayOf(r.startLocal)).toBe("Sun");
    expect(lastDayOf(r)).toBe("2026-09-05");
  });

  it("crosses a YEAR boundary without truncating to Jan 1", () => {
    expect(weekdayOf("2027-01-01")).toBe("Fri");
    const r = week("2027-01-01");
    expect(r.startLocal).toBe("2026-12-27");
    expect(weekdayOf(r.startLocal)).toBe("Sun");
    expect(lastDayOf(r)).toBe("2027-01-02");
  });

  it("crosses a LEAP-DAY boundary", () => {
    expect(weekdayOf("2028-02-29")).toBe("Tue");
    const r = week("2028-02-29");
    expect(r.startLocal).toBe("2028-02-27");
    expect(lastDayOf(r)).toBe("2028-03-04");
  });

  it("resolves the DST weeks to the right Sundays", () => {
    for (const [inside, expectedStart] of [
      ["2026-03-11", "2026-03-08"],
      ["2026-11-04", "2026-11-01"],
    ] as const) {
      const r = week(inside);
      expect(r.startLocal, inside).toBe(expectedStart);
      expect(weekdayOf(r.startLocal)).toBe("Sun");
      expect(r.endLocalExclusive).toBe(addDays(expectedStart, 7));
    }
  });

  it("the ACTUAL UTC window absorbs DST — 167h in spring, 169h in autumn", () => {
    const TZ = "America/Toronto";
    const H = 3_600_000;
    for (const [inside, expectedHours] of [
      ["2026-03-11", 167], // spring forward: the week is an hour SHORT
      ["2026-11-04", 169], // fall back: the week is an hour LONG
      ["2026-08-12", 168], // an ordinary week, as the control
    ] as const) {
      const r = week(inside);
      const startUtc = utcInstantFromLocal(r.startLocal, "00:00", TZ);
      const endUtc = utcInstantFromLocal(r.endLocalExclusive, "00:00", TZ);
      expect((endUtc.getTime() - startUtc.getTime()) / H, inside).toBe(expectedHours);
      expect(localTimeString(startUtc, TZ), `${inside} start`).toBe("00:00");
      expect(localTimeString(endUtc, TZ), `${inside} end`).toBe("00:00");
    }
  });

  it("consecutive weeks abut exactly across a DST transition — no gap, no overlap", () => {
    const TZ = "America/Toronto";
    for (const sunday of ["2026-03-01", "2026-03-08", "2026-10-25", "2026-11-01"]) {
      const a = week(sunday);
      const b = week(a.endLocalExclusive);
      expect(b.startLocal, sunday).toBe(a.endLocalExclusive);
      expect(
        utcInstantFromLocal(b.startLocal, "00:00", TZ).getTime(),
        `${sunday} boundary instant`,
      ).toBe(utcInstantFromLocal(a.endLocalExclusive, "00:00", TZ).getTime());
    }
  });
});

describe("dashboard week — it is the SAME boundary the calendar uses", () => {
  it("agrees with startOfWeek() on every day of a full year", () => {
    let d = "2026-01-01";
    for (let i = 0; i < 365; i++) {
      expect(week(d).startLocal, d).toBe(startOfWeek(d));
      d = addDays(d, 1);
    }
  });

  it("agrees with the calendar ON A SUNDAY — the case that was broken", () => {
    expect(week(SUN).startLocal).toBe(startOfWeek(SUN));
  });

  it("the period contract DELEGATES to the shared helper instead of re-deriving it", () => {
    const src = readFileSync(
      join(process.cwd(), "lib/booking/reporting-period.ts"),
      "utf8",
    );
    const code = src
      .split("\n")
      .filter((l) => !l.trimStart().startsWith("//"))
      .join("\n");
    expect(code).toMatch(/startOfWeek\s*\(\s*todayLocal\s*\)/);
    expect(code, "the Monday anchor must not come back").not.toMatch(/sinceMonday/);
    expect(code, "no hand-rolled day-of-week arithmetic").not.toMatch(/\(\s*dow\s*\+\s*6\s*\)\s*%\s*7/);
    expect(code).toMatch(/from "\.\/tz"/);
  });

  it("THE ALGORITHM HAS EXACTLY ONE HOME — no copy came back to the money module", () => {
    const metrics = readFileSync(
      join(process.cwd(), "lib/dashboard/practice-metrics.ts"),
      "utf8",
    )
      .split("\n")
      .filter((l) => !l.trimStart().startsWith("//"))
      .join("\n");
    expect(metrics).not.toMatch(/export function resolvePeriodRange/);
    expect(metrics).not.toMatch(/startOfWeek/);
    expect(metrics).toMatch(/from "@\/lib\/booking\/reporting-period"/);
  });
});

describe("dashboard week — the other periods are untouched", () => {
  it("'today' is still a single day", () => {
    const r = resolvePeriodRange(MON, "today");
    expect(r.startLocal).toBe(MON);
    expect(r.endLocalExclusive).toBe(addDays(MON, 1));
    expect(r.label).toBe("today");
  });

  it("'month' is still calendar-month anchored, including December rollover", () => {
    expect(resolvePeriodRange("2026-08-15", "month")).toEqual({
      startLocal: "2026-08-01",
      endLocalExclusive: "2026-09-01",
      label: "this month",
    });
    expect(resolvePeriodRange("2026-12-15", "month")).toEqual({
      startLocal: "2026-12-01",
      endLocalExclusive: "2027-01-01",
      label: "this month",
    });
  });
});
