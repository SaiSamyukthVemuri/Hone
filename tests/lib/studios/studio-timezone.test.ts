import { describe, expect, it } from "vitest";
import {
  describeTimezoneChange,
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
  it("refuses aliases and wrong casing that Intl alone would accept", () => {
    for (const raw of ["america/toronto", "America/TORONTO", "America/toronto", "EST", "GMT", "US/Eastern", "Canada/Eastern", "Etc/GMT+5", "Mars/Phobos", "Europe/Nowhere"]) {
      expect(parseStudioTimezone(raw)).toEqual({ ok: false, reason: "invalid" });
    }
  });
  it("accepts the studio's current stored zone unchanged", () => {
    expect(parseStudioTimezone("US/Eastern", "US/Eastern")).toEqual({ ok: true, value: "US/Eastern" });
  });
});

describe("describeTimezoneChange", () => {
  const now = new Date("2026-12-11T15:00:00.000Z");
  it("says bookings keep their moment and shows how one now displays", () => {
    expect(describeTimezoneChange("America/Toronto", "America/Los_Angeles", now)).toBe(
      "Existing appointments keep their exact moment in time. An appointment at 10:00 AM in America/Toronto will show as 7:00 AM in America/Los_Angeles.",
    );
  });
  it("names the day when the local date moves", () => {
    expect(describeTimezoneChange("America/Toronto", "Pacific/Auckland", now)).toBe(
      "Existing appointments keep their exact moment in time. An appointment at 10:00 AM in America/Toronto will show as 4:00 AM the next day in Pacific/Auckland.",
    );
    expect(describeTimezoneChange("Pacific/Auckland", "America/Toronto", now)).toBe(
      "Existing appointments keep their exact moment in time. An appointment at 10:00 AM in Pacific/Auckland will show as 4:00 PM the previous day in America/Toronto.",
    );
  });
});
