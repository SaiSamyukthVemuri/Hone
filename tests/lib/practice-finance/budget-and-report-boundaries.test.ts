import { describe, expect, it } from "vitest";
import { parseBudgetAmount } from "@/lib/practice-finance/budgets";
import { percentFromBp, shortDate } from "@/lib/practice-finance/format";
import { parseSourceAmount, parseSourceDate } from "@/lib/practice-finance/notion-import";
import { isWholeMonths, monthSegments } from "@/lib/practice-finance/period";

describe("monthly budget entry", () => {
  it("distinguishes clearing a budget from a zero or negative limit", () => {
    expect(parseBudgetAmount(" ")).toBeNull();
    expect(parseBudgetAmount("0")).toBe("invalid");
    expect(parseBudgetAmount("-1")).toBe("invalid");
  });

  it("preserves cents in a pasted dollar amount with a thousands separator", () => {
    expect(parseBudgetAmount("$1,234.05")).toBe(123405);
  });

  it("rejects fractional cents instead of rounding them into a budget", () => {
    expect(parseBudgetAmount("12.345")).toBe("invalid");
  });
});

describe("expense import previews", () => {
  it("normalizes an abbreviated month and an unpadded slash date to the same day", () => {
    expect(parseSourceDate("Feb. 9, 2024")).toBe("2024-02-09");
    expect(parseSourceDate("2024/2/9")).toBe("2024-02-09");
  });

  it("rejects an impossible date instead of moving the expense to May", () => {
    expect(parseSourceDate("April 31, 2026")).toBeNull();
  });

  it("accepts only the studio currency for a single-currency import", () => {
    expect(parseSourceAmount("US$25.00", "CAD")).toBeNull();
    expect(parseSourceAmount("CA$25.00", "CAD")).toBe(2500);
  });
});

describe("report display and periods", () => {
  it("distinguishes missing percentages from zero and scales basis points", () => {
    expect(percentFromBp(null)).toBe("");
    expect(percentFromBp(0)).toBe("0.0%");
    expect(percentFromBp(1250)).toBe("12.5%");
  });

  it("keeps leap day in the short report date across time zones", () => {
    expect(shortDate("2024-02-29")).toBe("Feb 29, 2024");
  });

  it("counts February through the 28th as a whole month only in a common year", () => {
    expect(isWholeMonths({ start: "2024-02-01", end: "2024-02-28" })).toBe(false);
    expect(isWholeMonths({ start: "2025-02-01", end: "2025-02-28" })).toBe(true);
  });

  it("splits a cross-year range into partial edges and a complete middle month", () => {
    expect(monthSegments({ start: "2025-12-29", end: "2026-02-02" })).toEqual([
      { month: "2025-12", start: "2025-12-29", end: "2025-12-31", wholeMonth: false },
      { month: "2026-01", start: "2026-01-01", end: "2026-01-31", wholeMonth: true },
      { month: "2026-02", start: "2026-02-01", end: "2026-02-02", wholeMonth: false },
    ]);
  });
});
