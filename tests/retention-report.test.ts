import { describe, expect, it } from "vitest";
import { retentionReport, type RetentionSnapshot } from "../lib/crm/retention-report";

function snapshot(
  clientId: string,
  lastVisitDate: string | null,
  hasFutureBooking: boolean | null = false,
): RetentionSnapshot {
  return { studioId: "studio-a", clientId, lastVisitDate, hasFutureBooking };
}

describe("retentionReport", () => {
  it("counts each calendar band at both boundaries, including leap day and DST", () => {
    const rows = [
      snapshot("a", "2024-04-30"),
      snapshot("b", "2024-04-01", true),
      snapshot("c", "2024-03-31"),
      snapshot("d", "2024-03-02"),
      snapshot("e", "2024-03-01", null),
      snapshot("f", "2024-02-01", true),
      snapshot("g", "2024-01-31"),
      snapshot("h", "2023-12-01", true),
      snapshot("i", null, true),
    ];
    expect(retentionReport("studio-a", "2024-04-30", rows)).toEqual({
      cohorts: {
        days0To29: { booked: 1, unbooked: 1, unknown: 0 },
        days30To59: { booked: 0, unbooked: 2, unknown: 0 },
        days60To89: { booked: 1, unbooked: 0, unknown: 1 },
        days90Plus: { booked: 1, unbooked: 1, unknown: 0 },
      },
      noCompletedVisit: 1,
    });
  });

  it("rejects mixed scope and duplicate clients before reporting any counts", () => {
    const row = snapshot("a", "2024-01-01");
    expect(() => retentionReport("studio-b", "2024-04-30", [row])).toThrow(/scope/);
    expect(() => retentionReport("studio-a", "2024-04-30", [row, row])).toThrow(/one snapshot/);
    expect(() => retentionReport("", "2024-04-30", [])).toThrow(/Studio/);
  });

  it("rejects rolled-over dates, timestamps and future completions", () => {
    for (const day of ["2023-02-29", "2024-01-01T15:45:00Z", "2024-05-01"]) {
      expect(() => retentionReport("studio-a", "2024-04-30", [snapshot("a", day)])).toThrow(RangeError);
    }
    expect(() => retentionReport("studio-a", "2024-04-31", [])).toThrow(RangeError);
  });
});
