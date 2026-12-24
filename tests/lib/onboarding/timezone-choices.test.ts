import { describe, expect, it } from "vitest";
import {
  parseStudioTimezone,
  studioTimezoneChoices,
  studioTimezoneOptions,
} from "@/lib/studios/studio-timezone";

// The onboarding picker offers only the studio's payment country's zones; a studio with no jurisdiction gets the full list.
describe("studioTimezoneChoices", () => {
  it("a Canadian studio sees Canadian zones only", () => {
    const ca = studioTimezoneChoices("CA");
    for (const tz of ["America/Toronto", "America/Vancouver", "America/Halifax", "America/St_Johns", "America/Winnipeg", "America/Edmonton", "America/Regina"]) {
      expect(ca).toContain(tz);
    }
    for (const tz of ["America/New_York", "America/Los_Angeles", "Europe/London", "UTC"]) expect(ca).not.toContain(tz);
  });

  it("a US studio sees US zones only", () => {
    const us = studioTimezoneChoices("US");
    for (const tz of ["America/New_York", "America/Chicago", "America/Denver", "America/Phoenix", "America/Los_Angeles", "America/Anchorage", "Pacific/Honolulu"]) {
      expect(us).toContain(tz);
    }
    for (const tz of ["America/Toronto", "America/Vancouver", "Europe/London", "UTC"]) expect(us).not.toContain(tz);
  });

  it("every offered country zone is one the save accepts, listed once", () => {
    for (const country of ["CA", "US"] as const) {
      const zones = studioTimezoneChoices(country);
      expect(new Set(zones).size).toBe(zones.length);
      for (const tz of zones) expect(parseStudioTimezone(tz)).toEqual({ ok: true, value: tz });
    }
  });

  it("a studio without a payment country gets the full list", () => {
    expect(studioTimezoneChoices(null)).toEqual(studioTimezoneOptions());
  });
});
