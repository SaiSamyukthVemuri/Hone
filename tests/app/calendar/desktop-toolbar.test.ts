import { describe, expect, it } from "vitest";
import { weekRangeLabel } from "@/app/(app)/calendar/calendar-format";
describe("weekRangeLabel — Google-style visible date range", () => {
  it("same month", () => {
    expect(weekRangeLabel("2026-07-07", "2026-07-13")).toBe("Jul 7 – 13, 2026");
  });
  it("crosses a month, same year", () => {
    expect(weekRangeLabel("2026-06-29", "2026-07-05")).toBe(
      "Jun 29 – Jul 5, 2026",
    );
  });
  it("crosses a year", () => {
    expect(weekRangeLabel("2025-12-29", "2026-01-04")).toBe(
      "Dec 29, 2025 – Jan 4, 2026",
    );
  });
});
