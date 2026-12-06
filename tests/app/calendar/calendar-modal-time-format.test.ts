import { describe, expect, it } from "vitest";
import { formatClockLabel, formatLocalDateLabel } from "@/lib/booking/tz";
describe("formatClockLabel — 12h vs 24h from an HH:MM machine value", () => {
  it("12h mode renders 1:00 PM / 3:00 PM (not 13:00 / 15:00)", () => {
    expect(formatClockLabel("13:00", "12h")).toBe("1:00 PM");
    expect(formatClockLabel("15:00", "12h")).toBe("3:00 PM");
    expect(formatClockLabel("09:05", "12h")).toBe("9:05 AM");
    expect(formatClockLabel("00:30", "12h")).toBe("12:30 AM");
    expect(formatClockLabel("12:00", "12h")).toBe("12:00 PM");
  });
  it("24h mode renders 13:00 / 15:00", () => {
    expect(formatClockLabel("13:00", "24h")).toBe("13:00");
    expect(formatClockLabel("15:00", "24h")).toBe("15:00");
    expect(formatClockLabel("09:05", "24h")).toBe("09:05");
  });
  it("no 13:00–23:00 style output survives in 12h mode", () => {
    for (let h = 13; h <= 23; h++) {
      const out = formatClockLabel(`${h}:30`, "12h");
      expect(out).not.toMatch(/\b(1[3-9]|2[0-3]):[0-5]\d\b/);
      expect(out).toMatch(/\d{1,2}:\d{2}\s(AM|PM)/);
    }
  });
  it("returns the input unchanged when it isn't a valid HH:MM (machine-safe)", () => {
    expect(formatClockLabel("nope", "12h")).toBe("nope");
    expect(formatClockLabel("25:00", "12h")).toBe("25:00");
  });
});
describe("formatLocalDateLabel — human date, no timezone shift", () => {
  it("'2026-07-09' → 'Jul 9, 2026' (date unchanged, no off-by-one)", () => {
    expect(formatLocalDateLabel("2026-07-09")).toBe("Jul 9, 2026");
    expect(formatLocalDateLabel("2026-01-01")).toBe("Jan 1, 2026");
    expect(formatLocalDateLabel("2026-12-31")).toBe("Dec 31, 2026");
  });
});
