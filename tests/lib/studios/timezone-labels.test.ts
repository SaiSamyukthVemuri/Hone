import { describe, expect, it } from "vitest";
import { filterTimezones, timezoneLabel } from "@/lib/studios/timezone-labels";

describe("friendly timezone names", () => {
  it("names a zone by its generic name and city", () => {
    expect(timezoneLabel("America/Toronto")).toBe("Eastern Time, Toronto");
    expect(timezoneLabel("America/Los_Angeles")).toBe("Pacific Time, Los Angeles");
  });

  it("uses the modern city name for a legacy identifier", () => {
    expect(timezoneLabel("Asia/Calcutta")).toBe("India Standard Time, Kolkata");
    expect(timezoneLabel("Asia/Kolkata")).toBe("India Standard Time, Kolkata");
    expect(timezoneLabel("Europe/Kiev")).toMatch(/, Kyiv$/);
  });

  it("names UTC plainly", () => {
    expect(timezoneLabel("UTC")).toBe("Coordinated Universal Time (UTC)");
  });

  it("falls back to an offset when the platform has no name for the zone", () => {
    expect(timezoneLabel("Asia/Kathmandu")).toMatch(/, Kathmandu$/);
    expect(timezoneLabel("Asia/Kathmandu")).not.toMatch(/^,/);
  });
});

describe("searching timezones", () => {
  const all = ["UTC", "America/Toronto", "America/New_York", "America/Los_Angeles", "Asia/Calcutta", "Europe/London", "Europe/Paris", "Australia/Sydney"];

  it("finds a zone by city, whatever the case", () => {
    expect(filterTimezones(all, "kolkata")).toEqual(["Asia/Calcutta"]);
    expect(filterTimezones(all, "TORONTO")).toEqual(["America/Toronto"]);
    expect(filterTimezones(all, "los angeles")).toEqual(["America/Los_Angeles"]);
  });

  it("finds zones by their generic name, matching whole words from their start", () => {
    expect(filterTimezones(all, "eastern")).toEqual(["America/Toronto", "America/New_York", "Australia/Sydney"]);
    expect(filterTimezones(all, "eastern time toronto")).toEqual(["America/Toronto"]);
    expect(filterTimezones(all, "ronto")).toEqual([]);
  });

  it("finds zones by region", () => {
    expect(filterTimezones(all, "europe")).toEqual(["Europe/London", "Europe/Paris"]);
  });

  it("finds zones by abbreviation", () => {
    expect(filterTimezones(all, "IST")).toEqual(["Asia/Calcutta"]);
    expect(filterTimezones(all, "PST")).toEqual(["America/Los_Angeles"]);
    expect(filterTimezones(all, "aest")).toEqual(["Australia/Sydney"]);
  });

  it("finds a zone by its identifier", () => {
    expect(filterTimezones(all, "America/New_York")).toEqual(["America/New_York"]);
  });

  it("returns every zone, in order, for an empty search", () => {
    expect(filterTimezones(all, "  ")).toEqual(all);
  });

  it("returns nothing for a search that matches no zone", () => {
    expect(filterTimezones(all, "atlantis")).toEqual([]);
  });
});
