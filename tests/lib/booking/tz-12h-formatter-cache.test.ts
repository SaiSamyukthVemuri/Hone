import { describe, expect, it, vi } from "vitest";
import { localTimeString12h } from "@/lib/booking/tz";

const ZONES = ["America/Toronto", "UTC", "Pacific/Kiritimati", "Asia/Kolkata", "Europe/London"];
const INSTANTS = [
  "2026-03-08T06:59:59Z",
  "2026-03-08T07:00:00Z",
  "2026-11-01T05:59:59Z",
  "2026-11-01T06:00:00Z",
  "2026-12-31T23:59:59Z",
  "2027-01-01T00:00:00Z",
  "2026-06-15T04:00:00Z",
];

function fresh12h(d: Date, tz: string) {
  return new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit", hour12: true }).format(d);
}

describe("12-hour studio time formatters", () => {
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
      expect(format(instant, "UTC")).toBe("3:00 PM");
      expect(format(instant, "UTC")).toBe("3:00 PM");
      expect(built).toBe(66);
      expect(format(instant, "America/Toronto")).toBe("11:00 AM");
      expect(built).toBe(66);
    } finally {
      Intl.DateTimeFormat = original;
    }
  });

  it("matches a fresh formatter across zones, daylight-saving changes and midnight", () => {
    for (let round = 0; round < 3; round++)
      for (const tz of ZONES)
        for (const iso of INSTANTS) {
          const d = new Date(iso);
          expect(localTimeString12h(d, tz), `${tz} ${iso}`).toBe(fresh12h(d, tz));
        }
  });

  it("throws for an invalid zone", () => {
    expect(() => localTimeString12h(new Date(), "Not/AZone")).toThrow(RangeError);
  });

  it("matches a fresh formatter for every supported zone, even after the cache fills", () => {
    const d = new Date("2026-06-15T12:00:00Z");
    for (const tz of Intl.supportedValuesOf("timeZone")) {
      expect(localTimeString12h(d, tz), tz).toBe(fresh12h(d, tz));
    }
  });
});
