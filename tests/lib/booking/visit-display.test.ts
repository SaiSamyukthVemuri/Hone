import { describe, expect, it } from "vitest";
import { cityFromTimeZone, dueTodayLine } from "@/lib/booking/visit-display";

describe("visit display", () => {
  it("shows the city, not the zone id", () => {
    expect(cityFromTimeZone("America/Toronto")).toBe("Toronto");
    expect(cityFromTimeZone("America/Argentina/Buenos_Aires")).toBe("Buenos Aires");
    expect(cityFromTimeZone("UTC")).toBe("UTC");
  });
  it("shows the price before tax with nothing due today, and only $0 when the price is unknown", () => {
    expect(dueTodayLine(12000)).toBe("$120 before tax · $0 due today");
    expect(dueTodayLine(4550)).toBe("$45.50 before tax · $0 due today");
    expect(dueTodayLine(null)).toBe("$0 due today");
  });
});
