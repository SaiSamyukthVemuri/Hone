import { afterEach, describe, expect, it, vi } from "vitest";
import {
  parseStudioTimezone,
  studioTimezoneChoices,
  studioTimezoneOptions,
} from "@/lib/studios/studio-timezone";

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

describe("country choices across ICU versions", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  async function withZones(listed: string[], aliases: Record<string, string>) {
    vi.resetModules();
    const formatted: string[] = [];
    vi.stubGlobal("Intl", {
      supportedValuesOf: () => listed,
      DateTimeFormat: class {
        constructor(_locale: string, private options: { timeZone: string }) {
          formatted.push(options.timeZone);
        }
        resolvedOptions() {
          const zone = this.options.timeZone;
          if (aliases[zone]) return { timeZone: aliases[zone] };
          if (zone === "UTC" || listed.includes(zone)) return { timeZone: zone };
          throw new RangeError(zone);
        }
      },
    });
    const { studioTimezoneChoices, matchListedTimezone } = await import("@/lib/studios/studio-timezone");
    return { studioTimezoneChoices, matchListedTimezone, formatted };
  }

  it("matches only linked names when the browser preserves input spellings", async () => {
    const pairs = [
      ["Asia/Kolkata", "Asia/Calcutta"],
      ["Europe/Kiev", "Europe/Kyiv"],
      ["America/Atikokan", "America/Coral_Harbour"],
      ["America/Indiana/Indianapolis", "America/Indianapolis"],
    ] as const;
    const { matchListedTimezone } = await withZones([...pairs.flat(), "America/Toronto", "America/New_York"], {});
    for (const [name, listed] of pairs) {
      expect(matchListedTimezone(name, [listed])).toBe(listed);
      expect(matchListedTimezone(listed, [name])).toBe(name);
    }
    expect(matchListedTimezone("America/Toronto", ["America/New_York"])).toBeNull();
  });

  it("uses listed legacy spellings in country order without resolving unrelated options", async () => {
    const { studioTimezoneChoices, formatted } = await withZones(
      ["Africa/Accra", "America/Chicago", "America/Indianapolis", "America/Louisville", "America/New_York"],
      { "America/Kentucky/Louisville": "America/Louisville", "America/Indiana/Indianapolis": "America/Indianapolis" },
    );
    expect(studioTimezoneChoices("US")).toEqual([
      "America/New_York", "America/Louisville", "America/Indianapolis", "America/Chicago",
    ]);
    expect(formatted).not.toContain("Africa/Accra");
  });

  it("keeps the first sorted equivalent and respects custom option order and exact matches", async () => {
    const options = ["America/Indianapolis", "America/Fort_Wayne"];
    const candidate = "America/Indiana/Indianapolis";
    const { studioTimezoneChoices, matchListedTimezone } = await withZones(options, {
      [candidate]: "America/Indianapolis",
      "America/Fort_Wayne": "America/Indianapolis",
      "Etc/UTC": "UTC",
    });
    expect(studioTimezoneChoices("US")).toEqual(["America/Fort_Wayne"]);
    expect(matchListedTimezone(candidate, options)).toBe("America/Indianapolis");
    expect(matchListedTimezone(candidate, [...options].reverse())).toBe("America/Fort_Wayne");
    expect(matchListedTimezone(candidate, [...options, candidate])).toBe(candidate);
    expect(matchListedTimezone("Etc/UTC", ["UTC"])).toBe("UTC");
    expect(matchListedTimezone("Mars/Phobos", ["UTC"])).toBeNull();
  });

  it("finds a listed alias when the resolved name is absent and skips unsupported zones", async () => {
    const { studioTimezoneChoices } = await withZones(["America/Coral_Harbour", "America/Toronto"], {
      "America/Coral_Harbour": "America/Atikokan",
      "America/Atikokan": "America/Atikokan",
    });
    expect(studioTimezoneChoices("CA")).toEqual(["America/Toronto", "America/Coral_Harbour"]);
    expect(studioTimezoneChoices(null)).toEqual(["America/Coral_Harbour", "America/Toronto", "UTC"]);
  });
});
