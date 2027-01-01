import { afterEach, describe, expect, it, vi } from "vitest";
import { planReminderSend, wallClockToInstant } from "@/lib/sms/reminder-quiet-hours";

afterEach(() => {
  vi.restoreAllMocks();
});

function utcFormatter(dayFirst = false) {
  function display(date: Date | number) {
    const iso = new Date(date).toISOString();
    const month = { type: "month", value: iso.slice(5, 7) };
    const day = { type: "day", value: iso.slice(8, 10) };
    return [
      { type: "year", value: iso.slice(0, 4) },
      { type: "literal", value: "-" },
      dayFirst ? day : month,
      { type: "literal", value: "-" },
      dayFirst ? month : day,
      { type: "literal", value: ", " },
      { type: "hour", value: iso.slice(11, 13) === "00" ? "24" : iso.slice(11, 13) },
      { type: "literal", value: ":" },
      { type: "minute", value: iso.slice(14, 16) },
    ];
  }
  const format = vi.fn((date: Date | number) => display(date).map((part) => part.value).join(""));
  const formatter = Object.defineProperties(new Intl.DateTimeFormat(), {
    formatToParts: { value: display },
    format: { value: format },
  });
  return { formatter, format };
}

describe("quiet-hour wall clocks", () => {
  const midnight = { year: 2026, month: 9, day: 10, hour: 0, minute: 5 };
  const expected = { ms: Date.parse("2026-09-10T00:05:00Z"), resolution: "exact" };

  it("distinguishes YYYY-MM-DD and YYYY-DD-MM on separate formatters", () => {
    const regular = utcFormatter();
    const reversed = utcFormatter(true);
    vi.spyOn(Intl, "DateTimeFormat").mockImplementation(function (_, options) {
      return options?.timeZone === "Test/DayFirst" ? reversed.formatter : regular.formatter;
    });
    for (const zone of ["Test/MonthFirst", "Test/DayFirst"]) {
      expect(wallClockToInstant(midnight, zone)).toEqual(expected);
      expect(planReminderSend("24h", expected.ms, zone)?.nominalMs).toBe(expected.ms - 86_400_000);
    }
    expect(regular.format).toHaveBeenCalled();
    expect(reversed.format).not.toHaveBeenCalled();
  });

  it.each(["changed separator", "format error"])("uses named parts after a %s", (scenario) => {
    const { formatter, format } = utcFormatter();
    vi.spyOn(Intl, "DateTimeFormat").mockImplementation(function () { return formatter; });
    const zone = `Test/${scenario}`;
    expect(wallClockToInstant(midnight, zone)).toEqual(expected);
    format.mockClear().mockImplementationOnce(() => {
      if (scenario === "format error") throw new RangeError();
      return "2026/09/09, 24:05";
    });
    expect(wallClockToInstant(midnight, zone)).toEqual(expected);
    expect(wallClockToInstant(midnight, zone)).toEqual(expected);
    expect(format).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["Pacific/Kwajalein", "1969-09-30", 12, 0, "overlap", "1969-09-30T01:00Z"],
    ["Pacific/Apia", "2011-12-30", 9, 0, "gap", "2011-12-30T19:00Z"],
    ["Australia/Lord_Howe", "2026-04-05", 1, 45, "overlap", "2026-04-04T14:45Z"],
    ["Australia/Lord_Howe", "2026-10-04", 2, 15, "gap", "2026-10-03T15:45Z"],
  ] as const)("resolves %s on %s using the actual offsets", (zone, date, hour, minute, resolution, instant) => {
    const [year, month, day] = date.split("-").map(Number);
    expect(wallClockToInstant({ year, month, day, hour, minute }, zone)).toEqual({ ms: Date.parse(instant), resolution });
  });
});
