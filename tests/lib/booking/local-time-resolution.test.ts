import { describe, expect, it, vi } from "vitest";

import { forAll } from "@/tests/helpers/mini-pbt";
import { localDateString, localTimeString, resolveLocalTime } from "@/lib/booking/tz";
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

// Proposed replacement for the gated "skipped time follows Hone's convention" property, which endorsed silently
// moving a skipped time. Under the policy no skipped time resolves to an instant, and a repeated time is never
// collapsed to one of its two instants.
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
