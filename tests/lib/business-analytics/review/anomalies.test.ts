import { describe, expect, it } from "vitest";

import { detectAnomalies, type ReviewMonth } from "@/lib/business-analytics/review/anomalies";

function months(latest: Partial<ReviewMonth> = {}): ReviewMonth[] {
  const dates = ["2023-08", "2023-09", "2023-10", "2023-11", "2023-12", "2024-01", "2024-02"];
  return [31, 30, 31, 30, 31, 31, 29].map((days, i) => ({
    month: dates[i],
    bookings: days * 10,
    cancelled: days,
    refundedCents: 0,
    collectedCents: days * 10_000,
    ...(i === 6 ? latest : {}),
  }));
}

describe("monthly business changes", () => {
  it("compares six prior months at the length of leap February, without scaling rates", () => {
    expect(detectAnomalies(months())).toEqual([
      { key: "bookings", unit: "count", actual: 290, usual: 290, state: "usual" },
      { key: "cancellations", unit: "percent", actual: 10, usual: 10, state: "usual" },
      { key: "refunds", unit: "cents", actual: 0, usual: 0, state: "usual" },
      { key: "collections", unit: "cents", actual: 290_000, usual: 290_000, state: "usual" },
    ]);
  });

  it("does not let a single historical outlier mask a material change", () => {
    const data = months({ bookings: 200, cancelled: 60, refundedCents: 5_000, collectedCents: 100_000 });
    data[0] = { ...data[0], bookings: 30, cancelled: 30, refundedCents: 300_000, collectedCents: 0 };
    expect(detectAnomalies(data).map((row) => row.state)).toEqual(["low", "high", "high", "low"]);
  });

  it("requires both a material change and a departure from historical variation", () => {
    const data = months({ bookings: 350, cancelled: 50, refundedCents: 4_999, collectedCents: 410_000 });
    for (let i = 0; i < 3; i++) data[i].collectedCents = data[i].bookings * 500;
    for (let i = 3; i < 6; i++) data[i].collectedCents = data[i].bookings * 1_500;
    expect(detectAnomalies(data).every((row) => row.state === "usual")).toBe(true);
  });

  it("can flag a shutdown while suppressing a rate with no denominator", () => {
    const data = months({ bookings: 0, cancelled: 0, collectedCents: 0 });
    expect(detectAnomalies(data).map((row) => row.state)).toEqual(["low", "unavailable", "usual", "low"]);
    expect(detectAnomalies(months({ bookings: 10, cancelled: 2 }))[1].state).toBe("usual");
  });

  it("distinguishes missing or invalid evidence from a measured zero", () => {
    const data = months({ refundedCents: null, cancelled: 291 });
    data[0].collectedCents = null;
    const [bookings, ...rest] = detectAnomalies(data);
    expect(bookings.state).toBe("usual");
    for (const row of rest) expect(row).toMatchObject({ state: "unavailable", actual: null, usual: null });
    expect(detectAnomalies(months({ refundedCents: -1 }))[2].state).toBe("unavailable");
    expect(detectAnomalies(months({ collectedCents: 1.5 }))[3].state).toBe("unavailable");
  });

  it("suppresses incomplete, gapped, duplicated, malformed or sparse history", () => {
    const sparse = months();
    sparse[0].bookings = 9;
    for (const data of [sparse, months().slice(1), months({ month: "2024-03" }), months({ month: "2024-01" }), months({ month: "2024-13" })]) {
      expect(detectAnomalies(data).map((row) => row.state)).toEqual(Array(4).fill("unavailable"));
    }
  });
});
