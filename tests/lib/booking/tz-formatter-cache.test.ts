import { describe, expect, it } from "vitest";
import { formatInZone, formatLocalDateLabel, localDateString, localTimeString, localTimeString12h } from "@/lib/booking/tz";
const fresh = {
  date: (d: Date, tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d),
  time12: (d: Date, tz: string) => new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit", hour12: true }).format(d),
  time: (d: Date, tz: string) => {
    const t = new Intl.DateTimeFormat("en-CA", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false }).format(d);
    return t.startsWith("24:") ? `00:${t.slice(3)}` : t;
  },
};
const ZONES = ["America/Toronto", "UTC", "Pacific/Kiritimati", "Asia/Kolkata", "Europe/London"];
const INSTANTS = ["2026-03-08T06:59:59Z", "2026-03-08T07:00:00Z", "2026-11-01T05:59:59Z", "2026-11-01T06:00:00Z", "2026-12-31T23:59:59Z", "2027-01-01T00:00:00Z", "2026-06-15T04:00:00Z"];
describe("per-zone formatters give the same text as a new formatter each time", () => {
  it("dates and times, across zones, daylight-saving edges and midnight, called repeatedly and in mixed order", () => {
    for (let round = 0; round < 3; round++)
      for (const tz of ZONES)
        for (const iso of INSTANTS) {
          const d = new Date(iso);
          expect(localDateString(d, tz), `${tz} ${iso}`).toBe(fresh.date(d, tz));
          expect(localTimeString(d, tz), `${tz} ${iso}`).toBe(fresh.time(d, tz));
          expect(localTimeString12h(d, tz), `${tz} ${iso}`).toBe(fresh.time12(d, tz));
        }
  });
  it("reuses each display format as the dates and times change", () => {
    const original = Intl.DateTimeFormat;
    let builds = 0;
    Intl.DateTimeFormat = new Proxy(original, {
      construct(target, args) {
        builds++;
        return Reflect.construct(target, args);
      },
    });
    try {
      for (let day = 1; day <= 20; day++) {
        const date = new Date(Date.UTC(2026, 2, day, 12));
        expect(localTimeString12h(date, "America/New_York")).toBe(day < 8 ? "7:00 AM" : "8:00 AM");
        expect(formatLocalDateLabel(date.toISOString().slice(0, 10))).toBe(`Mar ${day}, 2026`);
      }
      expect(builds).toBeLessThanOrEqual(2);
    } finally {
      Intl.DateTimeFormat = original;
    }
  });
  it("separates locales and display options even when the caller reuses an object", () => {
    const d = new Date("2026-06-15T12:34:00Z");
    const opts: { month: "long" | "2-digit" } = { month: "long" };
    expect(formatInZone(d, "UTC", "en-US", opts)).toBe("June");
    expect(formatInZone(d, "UTC", "fr-CA", opts)).toBe("juin");
    opts.month = "2-digit";
    expect(formatInZone(d, "UTC", "en-US", opts)).toBe("06");
    expect(() => formatInZone(new Date(NaN), "UTC", "en-US", opts)).toThrow(RangeError);
  });
  it("keeps zones distinct even when a caller supplies a custom serialization method", () => {
    const d = new Date("2026-04-01T01:30:00Z");
    const options = { month: "long" as const, toJSON: () => "month" };
    expect(formatInZone(d, "UTC", "en-US", options)).toBe("April");
    expect(formatInZone(d, "America/Toronto", "en-US", options)).toBe("March");
  });
  it("uses the current Intl constructor even when the same format was previously cached", () => {
    const original = Intl.DateTimeFormat;
    const date = new Date("2026-04-01T12:00:00Z");
    const label = () => formatInZone(date, "UTC", "en-US", { weekday: "long" });
    expect(label()).toBe("Wednesday");
    try {
      Intl.DateTimeFormat = new Proxy(original, {
        construct(target, args) {
          return Reflect.construct(target, ["fr-FR", args[1]]);
        },
      });
      expect(label()).toBe("mercredi");
    } finally {
      Intl.DateTimeFormat = original;
    }
    expect(label()).toBe("Wednesday");
  });
  it("an invalid zone still throws on every call (a failed build is not stored)", () => {
    expect(() => localDateString(new Date(), "Not/AZone")).toThrow(RangeError);
    expect(() => localDateString(new Date(), "Not/AZone")).toThrow(RangeError);
    expect(() => localTimeString(new Date(), "Not/AZone")).toThrow(RangeError);
    expect(() => localTimeString12h(new Date(), "Not/AZone")).toThrow(RangeError);
    expect(localDateString(new Date("2026-06-15T12:00:00Z"), "UTC")).toBe("2026-06-15");
  });
  it("the store is bounded: many zone-name variants still format correctly, and the module's own source caps what it keeps", async () => {
    const names = Intl.supportedValuesOf("timeZone");
    expect(names.length).toBeGreaterThan(64);
    const d = new Date("2026-06-15T12:00:00Z");
    for (const tz of names) {
      expect(localDateString(d, tz), tz).toBe(fresh.date(d, tz));
      expect(localTimeString(d, tz), tz).toBe(fresh.time(d, tz));
      expect(localTimeString12h(d, tz), tz).toBe(fresh.time12(d, tz));
    }
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("lib/booking/tz.ts", "utf8");
    expect(src).toMatch(/MAX_FORMATTERS_PER_KIND = 64/);
    expect(src).toMatch(/DATE_FORMATTERS\.size < MAX_FORMATTERS_PER_KIND/);
    expect(src).toMatch(/TIME_FORMATTERS\.size < MAX_FORMATTERS_PER_KIND/);
    expect(src).toMatch(/DISPLAY_FORMATTERS\.size >= MAX_FORMATTERS_PER_KIND/);
  });
});
