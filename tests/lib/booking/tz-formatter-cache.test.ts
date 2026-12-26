import { describe, expect, it, vi } from "vitest";
import { localDateString, localTimeString, localTimeString12h } from "@/lib/booking/tz";
const fresh = {
  date: (d: Date, tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d),
  time12h: (d: Date, tz: string) => new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit", hour12: true }).format(d),
  time: (d: Date, tz: string) => {
    const t = new Intl.DateTimeFormat("en-CA", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false }).format(d);
    return t.startsWith("24:") ? `00:${t.slice(3)}` : t;
  },
};
const ZONES = ["America/Toronto", "UTC", "Pacific/Kiritimati", "Asia/Kolkata", "Europe/London"];
const INSTANTS = ["2026-03-08T06:59:59Z", "2026-03-08T07:00:00Z", "2026-11-01T05:59:59Z", "2026-11-01T06:00:00Z", "2026-12-31T23:59:59Z", "2027-01-01T00:00:00Z", "2026-06-15T04:00:00Z"];
describe("per-zone formatters give the same text as a new formatter each time", () => {
  it("reuses a 12-hour formatter across a daylight-saving change and retains at most 64 zones", async () => {
    vi.resetModules();
    const { localTimeString12h: format } = await import("@/lib/booking/tz");
    const original = Intl.DateTimeFormat;
    let built = 0;
    Intl.DateTimeFormat = new Proxy(original, {
      construct(target, args) {
        built++;
        return Reflect.construct(target, args);
      },
    });
    try {
      const week = Array.from({ length: 7 }, (_, i) =>
        format(new Date(Date.UTC(2026, 2, 6 + i, 15)), "America/Toronto"),
      );
      expect(week).toEqual(["10:00 AM", "10:00 AM", "11:00 AM", "11:00 AM", "11:00 AM", "11:00 AM", "11:00 AM"]);
      expect(built).toBe(1);

      const instant = new Date("2026-03-08T15:00:00Z");
      const others = Intl.supportedValuesOf("timeZone").filter(zone => zone !== "America/Toronto" && zone !== "UTC");
      for (const zone of others.slice(0, 63)) format(instant, zone);
      expect(built).toBe(64);
      // The next zone still works, without displacing a cached formatter.
      expect(format(instant, "UTC")).toBe("3:00 PM");
      expect(format(instant, "UTC")).toBe("3:00 PM");
      expect(built).toBe(66);
      expect(format(instant, "America/Toronto")).toBe("11:00 AM");
      expect(built).toBe(66);
    } finally {
      Intl.DateTimeFormat = original;
    }
  });
  it("dates and times, across zones, daylight-saving edges and midnight, called repeatedly and in mixed order", () => {
    for (let round = 0; round < 3; round++)
      for (const tz of ZONES)
        for (const iso of INSTANTS) {
          const d = new Date(iso);
          expect(localDateString(d, tz), `${tz} ${iso}`).toBe(fresh.date(d, tz));
          expect(localTimeString(d, tz), `${tz} ${iso}`).toBe(fresh.time(d, tz));
          expect(localTimeString12h(d, tz), `${tz} ${iso}`).toBe(fresh.time12h(d, tz));
        }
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
      expect(localTimeString12h(d, tz), tz).toBe(fresh.time12h(d, tz));
    }
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("lib/booking/tz.ts", "utf8");
    expect(src).toMatch(/MAX_FORMATTERS_PER_KIND = 64/);
    expect(src).toMatch(/DATE_FORMATTERS\.size < MAX_FORMATTERS_PER_KIND/);
    expect(src).toMatch(/TIME_FORMATTERS\.size < MAX_FORMATTERS_PER_KIND/);
  });
});
