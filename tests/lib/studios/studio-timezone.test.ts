import { describe, expect, it } from "vitest";
import {
  describeTimezoneChange,
  matchListedTimezone,
  parseStudioTimezone,
  studioTimezoneOptions,
} from "@/lib/studios/studio-timezone";

describe("studioTimezoneOptions", () => {
  it("lists IANA zones plus UTC and preselects nothing", () => {
    const options = studioTimezoneOptions();
    expect(options).toContain("UTC");
    expect(options).toContain("Pacific/Auckland");
    expect(options).toContain("America/Toronto");
    expect(options).not.toContain("");
    expect(new Set(options).size).toBe(options.length);
  });
  it("keeps a studio's stored zone selectable even when it is not a canonical name", () => {
    expect(studioTimezoneOptions("US/Eastern")).toContain("US/Eastern");
    expect(studioTimezoneOptions()).not.toContain("US/Eastern");
  });
});

describe("parseStudioTimezone", () => {
  it("requires a value", () => {
    expect(parseStudioTimezone("  ")).toEqual({ ok: false, reason: "required" });
    expect(parseStudioTimezone(null)).toEqual({ ok: false, reason: "required" });
  });
  it("accepts a listed zone exactly as given", () => {
    expect(parseStudioTimezone(" Europe/London ")).toEqual({ ok: true, value: "Europe/London" });
  });
  it("accepts a current IANA region name that the runtime's list spells the legacy way", () => {
    expect(parseStudioTimezone("Asia/Kolkata")).toEqual({ ok: true, value: "Asia/Kolkata" });
    expect(parseStudioTimezone("Europe/Kyiv")).toEqual({ ok: true, value: "Europe/Kyiv" });
  });
  it("refuses abbreviations, US/*, Canada/*, Etc/* names and wrong casing", () => {
    for (const raw of ["america/toronto", "America/TORONTO", "America/toronto", "EST", "GMT", "US/Eastern", "Canada/Eastern", "Etc/GMT+5", "Mars/Phobos", "Europe/Nowhere"]) {
      expect(parseStudioTimezone(raw)).toEqual({ ok: false, reason: "invalid" });
    }
  });
  it("does not refuse every region alias: America/Montreal still passes", () => {
    expect(parseStudioTimezone("America/Montreal")).toEqual({ ok: true, value: "America/Montreal" });
  });
  it("accepts the studio's current stored zone unchanged", () => {
    expect(parseStudioTimezone("US/Eastern", "US/Eastern")).toEqual({ ok: true, value: "US/Eastern" });
  });
});

describe("describeTimezoneChange", () => {
  const CAVEAT = " The difference can change when either place changes its clocks.";
  it("names the date of its example, because the gap moves with daylight saving", () => {
    expect(describeTimezoneChange("America/Toronto", "Europe/London", new Date("2027-03-20T15:00:00.000Z"))).toBe(
      "Existing appointments keep their exact moment in time. On Mar 20, 2027, an appointment at 10:00 AM in America/Toronto shows as 2:00 PM in Europe/London." + CAVEAT,
    );
    expect(describeTimezoneChange("America/Toronto", "Europe/London", new Date("2027-04-10T15:00:00.000Z"))).toBe(
      "Existing appointments keep their exact moment in time. On Apr 10, 2027, an appointment at 10:00 AM in America/Toronto shows as 3:00 PM in Europe/London." + CAVEAT,
    );
  });
  it("leaves the caveat out when neither place changes its clocks", () => {
    expect(describeTimezoneChange("Asia/Kolkata", "Asia/Tokyo", new Date("2027-03-20T06:00:00.000Z"))).toBe(
      "Existing appointments keep their exact moment in time. On Mar 20, 2027, an appointment at 10:00 AM in Asia/Kolkata shows as 1:30 PM in Asia/Tokyo.",
    );
  });
  it("names the day when the local date moves", () => {
    const now = new Date("2026-12-11T15:00:00.000Z");
    expect(describeTimezoneChange("America/Toronto", "Pacific/Auckland", now)).toBe(
      "Existing appointments keep their exact moment in time. On Dec 11, 2026, an appointment at 10:00 AM in America/Toronto shows as 4:00 AM the next day in Pacific/Auckland." + CAVEAT,
    );
    expect(describeTimezoneChange("Pacific/Auckland", "America/Toronto", now)).toBe(
      "Existing appointments keep their exact moment in time. On Dec 12, 2026, an appointment at 10:00 AM in Pacific/Auckland shows as 4:00 PM the previous day in America/Toronto." + CAVEAT,
    );
  });
});

describe("matchListedTimezone", () => {
  it("finds the listed spelling of a browser zone the list spells the legacy way", () => {
    expect(matchListedTimezone("Asia/Kolkata", ["UTC", "Asia/Calcutta"])).toBe("Asia/Calcutta");
    expect(matchListedTimezone("Europe/Kyiv", ["Europe/Kiev", "UTC"])).toBe("Europe/Kiev");
    expect(matchListedTimezone("Asia/Calcutta", ["Asia/Kolkata"])).toBe("Asia/Kolkata");
  });
  it("prefers an exact listing and returns null for a zone not offered", () => {
    expect(matchListedTimezone("Europe/London", ["Europe/London"])).toBe("Europe/London");
    expect(matchListedTimezone("America/Toronto", ["Europe/London", "UTC"])).toBeNull();
    expect(matchListedTimezone("Mars/Phobos", ["UTC"])).toBeNull();
  });
});
