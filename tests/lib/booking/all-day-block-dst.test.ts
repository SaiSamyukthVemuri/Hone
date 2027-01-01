import { describe, expect, it } from "vitest";
import { utcInstantFromLocal, isAllDayInterval } from "@/lib/booking/tz";
const TZ = "America/Toronto";
const hours = (a: Date, b: Date) => (b.getTime() - a.getTime()) / 3_600_000;
function allDay(date: string, next: string) {
  return {
    start: utcInstantFromLocal(date, "00:00", TZ),
    end: utcInstantFromLocal(next, "00:00", TZ),
  };
}
describe("all-day block UTC interval is DST-correct", () => {
  it("a normal day is exactly 24 hours", () => {
    const { start, end } = allDay("2026-06-10", "2026-06-11");
    expect(hours(start, end)).toBe(24);
  });
  it("the spring-forward day (Toronto 2026-03-08) is 23 hours", () => {
    const { start, end } = allDay("2026-03-08", "2026-03-09");
    expect(hours(start, end)).toBe(23);
    expect(start.toISOString()).toBe("2026-03-08T05:00:00.000Z");
    expect(end.toISOString()).toBe("2026-03-09T04:00:00.000Z");
  });
  it("the fall-back day (Toronto 2026-11-01) is 25 hours", () => {
    const { start, end } = allDay("2026-11-01", "2026-11-02");
    expect(hours(start, end)).toBe(25);
    expect(start.toISOString()).toBe("2026-11-01T04:00:00.000Z");
    expect(end.toISOString()).toBe("2026-11-02T05:00:00.000Z");
  });
});
describe("isAllDayInterval detects all-day by local-midnight boundaries (item #4)", () => {
  const iso = (date: string, time: string) => utcInstantFromLocal(date, time, TZ).toISOString();
  it("is true for a NORMAL 24h day", () => {
    expect(isAllDayInterval(iso("2026-06-10", "00:00"), iso("2026-06-11", "00:00"), TZ)).toBe(true);
  });
  it("is true for the SPRING-FORWARD 23h day", () => {
    expect(isAllDayInterval(iso("2026-03-08", "00:00"), iso("2026-03-09", "00:00"), TZ)).toBe(true);
  });
  it("is true for the FALL-BACK 25h day", () => {
    expect(isAllDayInterval(iso("2026-11-01", "00:00"), iso("2026-11-02", "00:00"), TZ)).toBe(true);
  });
  it("is FALSE for a timed block (not on midnight boundaries)", () => {
    expect(isAllDayInterval(iso("2026-06-10", "13:00"), iso("2026-06-10", "14:00"), TZ)).toBe(false);
  });
  it("is FALSE for a 24h span that does NOT start at local midnight (never infer from duration)", () => {
    expect(isAllDayInterval(iso("2026-06-10", "06:00"), iso("2026-06-11", "06:00"), TZ)).toBe(false);
  });
  it("is FALSE for a midnight-to-midnight span longer than one day", () => {
    expect(isAllDayInterval(iso("2026-06-10", "00:00"), iso("2026-06-12", "00:00"), TZ)).toBe(false);
  });
  it("is FALSE for a block that starts mid-day and ends at the next local midnight", () => {
    expect(isAllDayInterval(iso("2026-06-10", "13:00"), iso("2026-06-11", "00:00"), TZ)).toBe(false);
  });
  it("is FALSE for a block that starts at local midnight and ends mid-day the next day", () => {
    expect(isAllDayInterval(iso("2026-06-10", "00:00"), iso("2026-06-11", "13:00"), TZ)).toBe(false);
  });
});
