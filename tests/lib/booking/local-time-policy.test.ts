import { describe, expect, it } from "vitest";

import { appointmentStartFromLocal, blockRangeFromLocal } from "@/lib/booking/local-time-policy";
import { utcInstantFromLocal } from "@/lib/booking/tz";

const TZ = "America/Toronto";

describe("appointmentStartFromLocal", () => {
  it("accepts an ordinary time", () => {
    expect(appointmentStartFromLocal("2027-06-15", "09:30", TZ, "12h")).toEqual({ ok: true, instant: new Date("2027-06-15T13:30:00.000Z") });
  });

  it("refuses a time the clocks skip and offers the same time either side of the change", () => {
    const r = appointmentStartFromLocal("2027-03-14", "02:30", TZ, "12h");
    expect(r).toEqual({
      ok: false,
      reason: "skipped",
      error: "2:30 AM doesn't exist on Mar 14, 2027: the clocks go forward. Choose 1:30 AM or 3:30 AM.",
      options: [
        { label: "1:30 AM", localTime: "01:30", occurrence: null },
        { label: "3:30 AM", localTime: "03:30", occurrence: null },
      ],
    });
  });

  it("refuses a skipped time even when an occurrence is supplied", () => {
    expect(appointmentStartFromLocal("2027-03-14", "02:30", TZ, "24h", "second")?.ok).toBe(false);
  });

  it("refuses a repeated time until one of its two instants is chosen, then keeps that instant", () => {
    const r = appointmentStartFromLocal("2027-11-07", "01:30", TZ, "12h");
    expect(r).toMatchObject({ ok: false, reason: "ambiguous" });
    if (!r || r.ok) return;
    expect(r.error).toBe("1:30 AM happens twice on Nov 7, 2027: the clocks go back. Choose 1:30 AM EDT (first) or 1:30 AM EST (second).");
    expect(r.options.map((o) => o.occurrence)).toEqual(["first", "second"]);
    expect(appointmentStartFromLocal("2027-11-07", "01:30", TZ, "12h", "first")).toEqual({ ok: true, instant: new Date("2027-11-07T05:30:00.000Z") });
    expect(appointmentStartFromLocal("2027-11-07", "01:30", TZ, "12h", "second")).toEqual({ ok: true, instant: new Date("2027-11-07T06:30:00.000Z") });
    expect(appointmentStartFromLocal("2027-11-07", "01:30", TZ, "12h", "third")?.ok).toBe(false);
  });

  it("gives no start for an empty or half-typed date or time", () => {
    for (const [date, time] of [["", "09:30"], ["2027-06", "09:30"], ["2027-02-30", "09:30"], ["2027-06-15", ""], ["2027-06-15", "25:00"]]) {
      expect(appointmentStartFromLocal(date, time, TZ, "12h"), `${date} ${time}`).toBeNull();
    }
  });

  it("offers only times on the chosen day when midnight itself is skipped", () => {
    expect(appointmentStartFromLocal("2026-09-06", "00:00", "America/Santiago", "24h")).toMatchObject({
      reason: "skipped", options: [{ label: "01:00", localTime: "01:00" }],
    });
  });

  it.each([
    ["Europe/London", "2027-03-28", "01:30", "2027-10-31"],
    ["Australia/Sydney", "2027-10-03", "02:30", "2027-04-04"],
    ["America/Los_Angeles", "2027-03-14", "02:30", "2027-11-07"],
  ])("applies in %s too, where the clocks change on other days", (tz, spring, skipped, fall) => {
    expect(appointmentStartFromLocal(spring, skipped, tz, "12h")).toMatchObject({ reason: "skipped" });
    const time = tz === "Australia/Sydney" ? "02:30" : "01:30";
    const first = appointmentStartFromLocal(fall, time, tz, "12h", "first");
    const second = appointmentStartFromLocal(fall, time, tz, "12h", "second");
    if (!first?.ok || !second?.ok) throw new Error("both occurrences resolve");
    expect(second.instant.getTime() - first.instant.getTime()).toBe(3_600_000);
  });

  it("is exactly what the app did before on every day of a year, except inside a clock change, and never stops a zone without one", () => {
    const refused: Record<string, number> = {};
    for (const tz of ["America/Toronto", "Australia/Sydney", "America/Phoenix", "Asia/Kolkata"]) {
      refused[tz] = 0;
      for (let day = Date.UTC(2027, 0, 1); day < Date.UTC(2028, 0, 1); day += 86_400_000) {
        const date = new Date(day).toISOString().slice(0, 10);
        for (const h of [0, 1, 2, 3, 9, 15, 21]) {
          const time = `${String(h).padStart(2, "0")}:30`;
          const r = appointmentStartFromLocal(date, time, tz, "12h");
          if (!r?.ok) refused[tz]++;
          else if (r.instant.getTime() !== utcInstantFromLocal(date, time, tz).getTime()) throw new Error(`${tz} ${date} ${time} moved`);
        }
      }
    }
    expect(refused).toEqual({
      "America/Toronto": 2, "Australia/Sydney": 2, "America/Phoenix": 0, "Asia/Kolkata": 0,
    });
  });
});

describe("blockRangeFromLocal", () => {
  it("refuses a block that starts or ends at a time the clocks skip", () => {
    expect(blockRangeFromLocal("2027-03-14", "02:15", "04:00", TZ, "12h")).toMatchObject({
      ok: false,
      error: "2:15 AM doesn't exist on Mar 14, 2027: the clocks go forward. Choose 1:15 AM or 3:15 AM.",
    });
    expect(blockRangeFromLocal("2027-03-14", "01:00", "02:30", TZ, "24h").ok).toBe(false);
  });

  it("covers the whole repeated hour: the start takes the first occurrence, the end the second", () => {
    expect(blockRangeFromLocal("2027-11-07", "01:00", "01:30", TZ, "12h")).toEqual({
      ok: true,
      startsAt: new Date("2027-11-07T05:00:00.000Z"),
      endsAt: new Date("2027-11-07T06:30:00.000Z"),
    });
  });

  it("leaves an ordinary block unchanged", () => {
    expect(blockRangeFromLocal("2027-06-15", "12:00", "13:00", TZ, "12h")).toEqual({
      ok: true,
      startsAt: new Date("2027-06-15T16:00:00.000Z"),
      endsAt: new Date("2027-06-15T17:00:00.000Z"),
    });
  });
});
