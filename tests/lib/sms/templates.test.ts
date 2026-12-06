import { describe, expect, it } from "vitest";
import {
  buildBookingConfirmationSms,
  build24hReminderSms,
  build2hReminderSms,
} from "@/lib/sms/templates";

const AFTERNOON = new Date("2026-06-03T18:30:00Z");
const TORONTO = "America/Toronto";
const VANCOUVER = "America/Vancouver";

const MILITARY = /\b(1[3-9]|2[0-3]):[0-5]\d\b/;
const TWELVE_HOUR = /\b\d{1,2}:[0-5]\d\s?(AM|PM)\b/;

const conf = (tz: string, startsAt = AFTERNOON) =>
  buildBookingConfirmationSms({
    studioName: "Willow",
    startsAt,
    timezone: tz,
    intakeUrl: null,
    manageUrl: "https://hone.care/manage/tok",
  });
const r24 = (tz: string, startsAt = AFTERNOON) =>
  build24hReminderSms({ studioName: "Willow", startsAt, timezone: tz, manageUrl: null });
const r2 = (tz: string, startsAt = AFTERNOON) =>
  build2hReminderSms({ studioName: "Willow", startsAt, timezone: tz, manageUrl: null });

describe("SMS templates render 12-hour (not military) time", () => {
  it("confirmation SMS uses 12-hour time", () => {
    const body = conf(TORONTO);
    expect(body).toContain("2:30 PM");
    expect(body).toMatch(TWELVE_HOUR);
    expect(body).not.toMatch(MILITARY);
  });
  it("24h reminder SMS uses 12-hour time", () => {
    const body = r24(TORONTO);
    expect(body).toContain("2:30 PM");
    expect(body).toMatch(TWELVE_HOUR);
    expect(body).not.toMatch(MILITARY);
  });
  it("2h reminder SMS uses 12-hour time", () => {
    const body = r2(TORONTO);
    expect(body).toContain("2:30 PM");
    expect(body).toMatch(TWELVE_HOUR);
    expect(body).not.toMatch(MILITARY);
  });

  it("NO SMS template renders 24-hour time across afternoon/evening hours", () => {
    for (let h = 13; h <= 23; h++) {
      const startsAt = new Date(`2026-06-03T${String(h).padStart(2, "0")}:30:00Z`);
      for (const body of [conf("UTC", startsAt), r24("UTC", startsAt), r2("UTC", startsAt)]) {
        expect(body).not.toMatch(MILITARY);
        expect(body).toMatch(TWELVE_HOUR);
      }
    }
  });
});

describe("timezone behavior is preserved (only the display format changed)", () => {
  it("the same instant renders in the correct local 12-hour time per timezone", () => {
    expect(conf(TORONTO)).toContain("2:30 PM");
    expect(conf(VANCOUVER)).toContain("11:30 AM");
  });
  it("the displayed DATE follows the timezone, not naive UTC", () => {
    const lateNight = new Date("2026-06-04T01:00:00Z");
    const body = conf(TORONTO, lateNight);
    expect(body).toContain("June 3");
    expect(body).toContain("9:00 PM");
    expect(body).not.toContain("June 4");
  });
  it("the year is omitted from the moment phrase", () => {
    expect(conf(TORONTO)).not.toContain("2026");
  });
});
