import { describe, expect, it } from "vitest";
import { nextCalendarDay } from "@/lib/portal/rebook-dates";

describe("nextCalendarDay", () => {
  it("advances an ordinary date", () => {
    expect(nextCalendarDay("2026-10-07")).toBe("2026-10-08");
  });

  it("crosses a month boundary", () => {
    expect(nextCalendarDay("2026-10-31")).toBe("2026-11-01");
  });

  it("crosses a year boundary", () => {
    expect(nextCalendarDay("2026-12-31")).toBe("2027-01-01");
  });

  it("handles a leap day", () => {
    expect(nextCalendarDay("2028-02-28")).toBe("2028-02-29");
    expect(nextCalendarDay("2028-02-29")).toBe("2028-03-01");
  });

  it("handles a NON-leap February", () => {
    expect(nextCalendarDay("2026-02-28")).toBe("2026-03-01");
  });

  it("REGRESSION: an empty string is not a date, and is not 1900", () => {
    expect(nextCalendarDay("")).toBeNull();
    expect(nextCalendarDay("")).not.toBe("1900-01-02");
  });

  it("REGRESSION: a non-date does not throw", () => {
    expect(() => nextCalendarDay("not-a-date")).not.toThrow();
    expect(nextCalendarDay("not-a-date")).toBeNull();
  });

  it("rejects anything that is not exactly YYYY-MM-DD", () => {
    for (const bad of [
      " ",
      "2026",
      "2026-10",
      "2026-1-7",
      "26-10-07",
      "2026/10/07",
      "2026-10-07T00:00:00Z",
      " 2026-10-07",
      "2026-10-07 ",
    ]) {
      expect(nextCalendarDay(bad), bad).toBeNull();
    }
  });

  it("rejects a well-shaped but impossible calendar date", () => {
    expect(nextCalendarDay("2026-13-01")).toBeNull();
    expect(nextCalendarDay("2026-00-10")).toBeNull();
    expect(nextCalendarDay("2026-02-30")).toBeNull();
    expect(nextCalendarDay("2026-04-31")).toBeNull();
  });

  it("REGRESSION: a sub-100 year is not silently mapped into the 1900s", () => {
    expect(nextCalendarDay("0026-01-01")).toBeNull();
    expect(nextCalendarDay("0099-06-15")).toBeNull();
  });

  it("NON-VACUITY: the rejection set does not swallow valid input", () => {
    const valid = ["2026-01-01", "2026-06-15", "2099-12-30"];
    for (const v of valid) expect(nextCalendarDay(v), v).not.toBeNull();
  });

  it("always answers a well-formed date or null — never a partial result", () => {
    const inputs = ["2026-10-07", "", "junk", "2026-13-01", "2026-02-30"];
    for (const i of inputs) {
      const out = nextCalendarDay(i);
      if (out !== null) expect(out, i).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });
});
