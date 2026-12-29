import zoneLabels from "@/lib/onboarding/zone-labels.json";
import { describe, expect, it, vi } from "vitest";
import {
  ZONES_BY_ABBREVIATION,
  filterTimezoneOptions,
  filterTimezones,
  timezoneLabel,
  timezoneOptions,
  timezoneOptionsFromLabels,
} from "@/lib/studios/timezone-labels";
import { studioTimezoneOptions } from "@/lib/studios/studio-timezone";

describe("friendly timezone names", () => {
  it("names a zone by a name and its city", () => {
    expect(timezoneLabel("America/Toronto")).toMatch(/^[A-Z][^,]*, Toronto$/);
    expect(timezoneLabel("America/Los_Angeles")).toMatch(/^[A-Z][^,]*, Los Angeles$/);
  });

  it("uses the modern city name for a legacy identifier", () => {
    expect(timezoneLabel("Asia/Calcutta")).toMatch(/, Kolkata$/);
    expect(timezoneLabel("Asia/Kolkata")).toMatch(/, Kolkata$/);
    expect(timezoneLabel("Europe/Kiev")).toMatch(/, Kyiv$/);
    expect(timezoneLabel("Asia/Saigon")).toMatch(/, Ho Chi Minh City$/);
  });

  it("names UTC plainly", () => {
    expect(timezoneLabel("UTC")).toBe("Coordinated Universal Time (UTC)");
  });

  it("falls back to an offset when the platform has no name for the zone", () => {
    expect(timezoneLabel("Asia/Kathmandu")).toMatch(/, Kathmandu$/);
    expect(timezoneLabel("Asia/Kathmandu")).not.toMatch(/^,/);
  });

  it.each([
    ["Named", "Pacific Time", "Pacific Time", 0],
    ["Offset", "GMT+5:30", "UTC+5:45", 1],
    ["Missing", null, "UTC+5:45", 1],
    ["Unsupported", new RangeError(), "UTC+5:45", 1],
  ] as const)("requests a short name only as a fallback for Test/%s", (city, generic, expected, shortCount) => {
    const zone = `Test/${city}`;
    const before = Intl.DateTimeFormat;
    let short = 0;
    Intl.DateTimeFormat = new Proxy(before, {
      construct(_, [, options]) {
        if (options.timeZoneName === "short") {
          short++;
          return {
            formatToParts: (at: Date) => [
              { type: "timeZoneName", value: at.getUTCMonth() === 0 ? "GMT+5:45" : "GMT+6:45" },
            ],
          };
        }
        if (generic instanceof RangeError) throw generic;
        return { formatToParts: () => generic ? [{ type: "timeZoneName", value: generic }] : [] };
      },
    });
    try {
      expect(timezoneLabel(zone)).toBe(`${expected}, ${city}`);
      expect(filterTimezones([zone], expected)).toEqual([zone]);
      expect(short).toBe(shortCount);
    } finally {
      Intl.DateTimeFormat = before;
    }
  });

  it("uses UTC with the city when neither format accepts the zone", () => {
    expect(timezoneLabel("Invalid/Unknown_City")).toBe("UTC, Unknown City");
  });

  it("builds each option once, with its label, so the browser never recomputes it", () => {
    const [toronto] = timezoneOptions(["America/Toronto"]);
    expect(toronto.value).toBe("America/Toronto");
    expect(toronto.label).toBe(timezoneLabel("America/Toronto"));
    expect(JSON.parse(JSON.stringify(toronto))).toEqual(toronto);
  });
});

describe("the abbreviation table", () => {
  it("names only real IANA zones", () => {
    for (const [abbreviation, zones] of Object.entries(ZONES_BY_ABBREVIATION)) {
      expect(abbreviation).toMatch(/^[A-Z]{2,5}$/);
      for (const tz of zones) expect(() => new Intl.DateTimeFormat("en-US", { timeZone: tz }), tz).not.toThrow();
    }
  });

  it("covers zones that keep one offset all year", () => {
    const all = studioTimezoneOptions();
    expect(filterTimezones(all, "AEST")).toContain("Australia/Brisbane");
    expect(filterTimezones(all, "AEST")).toContain("Australia/Sydney");
    expect(filterTimezones(all, "HKT")).toEqual(["Asia/Hong_Kong"]);
    expect(filterTimezones(all, "ACST")).toContain("Australia/Darwin");
    expect(filterTimezones(all, "ACST")).toContain("Australia/Adelaide");
    expect(filterTimezones(all, "AWST")).toContain("Australia/Perth");
    expect(filterTimezones(all, "ACWST")).toEqual(["Australia/Eucla"]);
  });
});

describe("searching timezones", () => {
  const all = ["UTC", "America/Toronto", "America/New_York", "America/Los_Angeles", "Asia/Calcutta", "Europe/London", "Europe/Paris", "Australia/Sydney"];

  it("finds a zone by city, whatever the case", () => {
    expect(filterTimezones(all, "kolkata")).toEqual(["Asia/Calcutta"]);
    expect(filterTimezones(all, "TORONTO")).toEqual(["America/Toronto"]);
    expect(filterTimezones(all, "los angeles")).toEqual(["America/Los_Angeles"]);
  });

  it("matches place words from their start, never from their middle", () => {
    expect(filterTimezones(all, "tor")).toEqual(["America/Toronto"]);
    expect(filterTimezones(all, "ronto")).toEqual([]);
  });

  it("finds a zone by the words of its own name", () => {
    const name = timezoneLabel("America/Toronto").split(",")[0];
    expect(filterTimezones(all, `${name} toronto`)).toEqual(["America/Toronto"]);
  });

  it("finds zones by region", () => {
    expect(filterTimezones(all, "europe")).toEqual(["Europe/London", "Europe/Paris"]);
  });

  it("finds zones by abbreviation", () => {
    expect(filterTimezones(all, "IST")).toEqual(["Asia/Calcutta"]);
    expect(filterTimezones(all, "PST")).toEqual(["America/Los_Angeles"]);
    expect(filterTimezones(all, "aest")).toEqual(["Australia/Sydney"]);
  });

  it("matches an abbreviation exactly, not as the start of a city", () => {
    const zones = ["Europe/Istanbul", "Asia/Calcutta", "Europe/Dublin"];
    expect(filterTimezones(zones, "IST")).toEqual(["Asia/Calcutta", "Europe/Dublin"]);
    expect(filterTimezones(zones, "ist")).not.toContain("Europe/Istanbul");
    expect(filterTimezones(zones, "ista")).toEqual(["Europe/Istanbul"]);
  });

  it("lists whole-word matches before matches on the start of a word", () => {
    const zones = ["America/Indiana/Knox", "America/Indianapolis", "Asia/Calcutta", "Indian/Maldives"];
    const found = filterTimezones(zones, "india");
    expect(found[0]).toBe("Asia/Calcutta");
    expect(found).toEqual(expect.arrayContaining(zones));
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

  it("searches prepared options without calling the platform's timezone names", () => {
    const options = timezoneOptions(all);
    const before = Intl.DateTimeFormat;
    Intl.DateTimeFormat = (() => {
      throw new Error("Intl used while searching");
    }) as unknown as typeof Intl.DateTimeFormat;
    try {
      expect(filterTimezoneOptions(options, "kolkata").map((o) => o.value)).toEqual(["Asia/Calcutta"]);
      expect(filterTimezoneOptions(options, "PST").map((o) => o.value)).toEqual(["America/Los_Angeles"]);
    } finally {
      Intl.DateTimeFormat = before;
    }
  });
});

describe("setup timezone labels", () => {
  it("uses the supplied choices in order with no per-zone Intl work on the known list", () => {
    const zones = Object.keys(zoneLabels);
    expect(zones.length).toBeGreaterThan(400);
    const formatter = vi.spyOn(Intl, "DateTimeFormat");
    try {
      const options = timezoneOptionsFromLabels(zones, zoneLabels);
      expect(formatter).not.toHaveBeenCalled();
      expect(options.map(o => o.value)).toEqual(zones);
      expect(filterTimezoneOptions(options, "EDT Toronto").map(o => o.value)).toEqual(["America/Toronto"]);
      expect(filterTimezoneOptions(options, "Pacific Vancouver").map(o => o.value)).toEqual(["America/Vancouver"]);
    } finally {
      formatter.mockRestore();
    }
  });

  it("does not widen a country list and retains live formatting for unlisted zones", () => {
    const zones = ["America/Vancouver", "America/Toronto"];
    const options = timezoneOptionsFromLabels(zones, { "America/Vancouver": "Example", "Europe/London": "Ignored" });
    expect(options.map(o => o.value)).toEqual(zones);
    expect(options[0].label).toBe("Example");
    expect(options[1]).toEqual(timezoneOptions(["America/Toronto"])[0]);
    expect(timezoneLabel("America/Vancouver")).not.toBe("Example");
  });
});
