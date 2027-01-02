import { describe, expect, it } from "vitest";
import { nextMonth, previousMonth } from "@/lib/booking/first-visit-calendar";
import { isInMonth, parseDateString } from "@/lib/booking/month-grid";
import { typedStudioInstant } from "@/lib/booking/typed-time";
import { localLongDate } from "@/lib/booking/tz";
import { resolvePractitionerOwnHours } from "@/lib/calendar/day-availability";

describe("booking times typed in the studio's time zone", () => {
  it("rejects February 29 in a non-leap year instead of rolling into March", () => {
    expect(typedStudioInstant("2026-02-29", "10:00", "UTC")).toBeNull();
    expect(typedStudioInstant("2024-02-29", "10:00", "UTC")?.toISOString()).toBe("2024-02-29T10:00:00.000Z");
  });

  it("rejects hours and minutes that would roll into the next day or hour", () => {
    expect(typedStudioInstant("2026-01-01", "24:00", "UTC")).toBeNull();
    expect(typedStudioInstant("2026-01-01", "09:60", "UTC")).toBeNull();
  });

  it("converts a Kathmandu booking just after New Year into the previous UTC year", () => {
    const start = typedStudioInstant("2026-01-01", "00:15", "Asia/Kathmandu");
    expect(start?.toISOString()).toBe("2025-12-31T18:30:00.000Z");
  });

  it("applies Toronto's winter and summer offsets to the same local hour", () => {
    const toronto = (date: string) => typedStudioInstant(date, "10:00", "America/Toronto")?.toISOString();
    expect(toronto("2026-01-01")).toBe("2026-01-01T15:00:00.000Z");
    expect(toronto("2026-07-01")).toBe("2026-07-01T14:00:00.000Z");
  });
});

describe("calendar dates", () => {
  it("displays the studio weekday and year when UTC has reached January", () => {
    const date = new Date("2026-01-01T01:00:00Z");
    expect(localLongDate(date, "America/Vancouver")).toBe("Wednesday, December 31, 2025");
  });

  it("moves the first-visit picker between December and January in both directions", () => {
    expect(previousMonth("2026-01-01")).toBe("2025-12-01");
    expect(nextMonth("2025-12-31")).toBe("2026-01-01");
  });

  it("requires an unambiguous grid date in the selected month and year", () => {
    expect(isInMonth("2025-01-01", "2026-01-01")).toBe(false);
    expect(isInMonth("2026-01-31", "2026-01-01")).toBe(true);
    expect(() => parseDateString("01/02/2026")).toThrow(/YYYY-MM-DD/);
  });
});

describe("practitioner hours on New Year's Day", () => {
  const day = { date: "2026-01-01", dayOfWeek: 4, practitionerId: "pat" };
  const studio = {
    id: "weekly", studio_id: "studio", day_of_week: 4, is_open: true,
    open_time: "09:00", close_time: "17:00", created_at: "", updated_at: "",
  };
  const own = { ...studio, id: "personal", practitioner_id: "pat", open_time: "10:00" };
  const closed = {
    ...studio, id: "holiday", effective_date: day.date, note: null, is_open: false, open_time: null, close_time: null,
  };

  it("leaves the window empty when only a colleague has hours", () => {
    const defaults = [{ ...own, practitioner_id: "lee" }];
    expect(resolvePractitionerOwnHours({ ...day, defaults, overrides: [] }).window).toBeNull();
  });

  it("attributes a holiday closure to the studio despite regular practitioner hours", () => {
    expect(resolvePractitionerOwnHours({ ...day, defaults: [studio, own], overrides: [closed] })).toEqual({
      source: "studio", window: { isOpen: false, openTime: null, closeTime: null },
    });
  });

  it("attributes a dated exception to the practitioner even when the studio is closed", () => {
    const special = { ...own, id: "special", effective_date: day.date, note: null, open_time: "11:00" };
    expect(resolvePractitionerOwnHours({ ...day, defaults: [studio, own], overrides: [special, closed] })).toEqual({
      source: "own", window: { isOpen: true, openTime: "11:00", closeTime: "17:00" },
    });
  });
});
