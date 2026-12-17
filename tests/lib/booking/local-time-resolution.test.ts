import { describe, expect, it, vi } from "vitest";

import { forAll } from "@/tests/helpers/mini-pbt";
import { localDateString, localTimeString, resolveLocalTime, tzOffsetMinutes } from "@/lib/booking/tz";
import { wallClockToInstant } from "@/lib/sms/reminder-quiet-hours";
import { TZ_ZONES, exists, hhmm, pickDay } from "./tz-spec";

vi.setConfig({ testTimeout: 60_000 });

const iso = (d: Date) => d.toISOString();

describe("resolveLocalTime: the daylight saving policy for a chosen wall-clock time", () => {
  it("an ordinary time is exact", () => {
    const r = resolveLocalTime("2027-06-15", "09:30", "America/Toronto");
    expect(r).toEqual({ kind: "exact", instant: new Date("2027-06-15T13:30:00.000Z") });
  });

  it("a time the clocks skip is not an instant; the same clock time either side of the change is offered", () => {
    expect(resolveLocalTime("2027-03-14", "02:30", "America/Toronto")).toEqual({
      kind: "skipped",
      earlier: new Date("2027-03-14T06:30:00.000Z"),
      later: new Date("2027-03-14T07:30:00.000Z"),
    });
    const london = resolveLocalTime("2027-03-28", "01:30", "Europe/London");
    expect(london.kind).toBe("skipped");
    const santiago = resolveLocalTime("2026-09-06", "00:00", "America/Santiago");
    expect(santiago.kind).toBe("skipped");
  });

  it("a time the clocks repeat has two instants, in both hemispheres", () => {
    const toronto = resolveLocalTime("2027-11-07", "01:30", "America/Toronto");
    expect(toronto).toEqual({ kind: "ambiguous", earlier: new Date("2027-11-07T05:30:00.000Z"), later: new Date("2027-11-07T06:30:00.000Z") });
    const london = resolveLocalTime("2027-10-31", "01:30", "Europe/London");
    expect(london).toEqual({ kind: "ambiguous", earlier: new Date("2027-10-31T00:30:00.000Z"), later: new Date("2027-10-31T01:30:00.000Z") });
    const sydney = resolveLocalTime("2027-04-04", "02:30", "Australia/Sydney");
    expect(sydney.kind).toBe("ambiguous");
  });
});

// Daylight saving policy (approved 17 Dec 2026, HON-268): no skipped time resolves to an instant, and a repeated
// time is never collapsed to one of its two instants. Replaces the old "skipped time follows Hone's convention" case.
const RUNS = 200;
describe("time zone properties under the daylight saving policy", () => {
  it("every wall-clock time is exact, skipped or repeated, matching whether it exists, in every zone", () =>
    forAll(RUNS, (r) => ({ tz: r.pick(TZ_ZONES), dayIndex: r.int(0, 20), minute: r.int(0, 287) * 5, minute2: 0 }), (c) => {
      const date = pickDay(c);
      const time = hhmm(c.minute);
      const res = resolveLocalTime(date, time, c.tz);
      const [y, mo, d] = date.split("-").map(Number);
      const sms = wallClockToInstant({ year: y, month: mo, day: d, hour: Math.floor(c.minute / 60), minute: c.minute % 60 }, c.tz)!;
      if (!exists(date, time, c.tz)) {
        expect(res.kind, `${c.tz} ${date} ${time}`).toBe("skipped");
        expect(sms.resolution).toBe("gap");
        if (res.kind !== "skipped") return "skipped";
        expect(res.earlier.getTime()).toBeLessThan(res.later.getTime());
        for (const alt of [res.earlier, res.later]) {
          const back = resolveLocalTime(localDateString(alt, c.tz), localTimeString(alt, c.tz), c.tz);
          expect(back.kind, `${c.tz} ${date} ${time} alternative ${iso(alt)}`).not.toBe("skipped");
        }
        return "skipped";
      }
      expect(res.kind, `${c.tz} ${date} ${time}`).not.toBe("skipped");
      const instants = res.kind === "exact" ? [res.instant] : res.kind === "ambiguous" ? [res.earlier, res.later] : [];
      for (const u of instants) expect({ date: localDateString(u, c.tz), time: localTimeString(u, c.tz) }).toEqual({ date, time });
      expect(sms.resolution).toBe(res.kind === "ambiguous" ? "overlap" : "exact");
      expect(sms.ms).toBe(instants[0].getTime());
      return res.kind;
    }));
});

// tz.ts caches formatters for 64 zones only; checking every zone needs its own cache to stay fast.
function wallClock(tz: string): (ms: number) => string {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return (ms) => {
    const p = Object.fromEntries(f.formatToParts(ms).map((x) => [x.type, x.value]));
    return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
  };
}

describe("every zone a studio can choose", () => {
  it("around each 2027 clock change, every half hour resolves to exact, skipped or repeated as it really occurs", () => {
    let skipped = 0;
    let repeated = 0;
    for (const tz of Intl.supportedValuesOf("timeZone")) {
      const f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
      const wall = wallClock(tz);
      const occurs = (date: string, time: string) => {
        const base = Date.parse(`${date}T${time}:00Z`);
        for (let o = -15 * 60; o <= 15 * 60; o += 15) if (wall(base - o * 60_000) === `${date} ${time}`) return true;
        return false;
      };
      let prev = f.format(Date.UTC(2027, 0, 1, 12));
      for (let t = Date.UTC(2027, 0, 2, 12); t < Date.UTC(2028, 0, 1); t += 86_400_000) {
        const now = f.format(t);
        if (now === prev) continue;
        prev = now;
        let lo = t - 86_400_000;
        let hi = t;
        const before = tzOffsetMinutes(new Date(lo), tz);
        while (hi - lo > 60_000) {
          const mid = lo + Math.floor((hi - lo) / 120_000) * 60_000;
          if (tzOffsetMinutes(new Date(mid), tz) === before) lo = mid;
          else hi = mid;
        }
        const [date, clock] = wall(hi).split(" ");
        const atChange = Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3));
        for (let k = -6; k <= 6; k++) {
          const m = atChange - (atChange % 30) + k * 30;
          if (m < 0 || m >= 24 * 60) continue;
          const time = hhmm(m);
          const res = resolveLocalTime(date, time, tz);
          if (!occurs(date, time)) {
            expect(res.kind, `${tz} ${date} ${time}`).toBe("skipped");
            skipped++;
            continue;
          }
          const instants = res.kind === "exact" ? [res.instant] : res.kind === "ambiguous" ? [res.earlier, res.later] : [];
          expect(instants.length, `${tz} ${date} ${time}`).toBeGreaterThan(0);
          for (const u of instants) expect(wall(u.getTime()), `${tz} ${date} ${time}`).toBe(`${date} ${time}`);
          if (res.kind === "ambiguous") repeated++;
        }
      }
    }
    expect(skipped).toBeGreaterThan(50);
    expect(repeated).toBeGreaterThan(50);
  });
});
