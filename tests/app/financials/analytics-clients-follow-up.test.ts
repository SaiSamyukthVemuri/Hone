import { describe, expect, it, vi } from "vitest";
vi.mock("@/components/pending-link", () => ({ PendingLink: () => null }));
const { followUp } = await import("@/app/(app)/financials/analytics/clients-screen");

const row = (hasNextBooking: boolean | null, beyondUsual: boolean | null) => ({
  rowKey: "r", name: "Client", firstVisitDate: null, periodVisits: 1, periodPaidCents: null, lifetimePaidCents: null,
  averageGapDays: null, lastVisitDate: null, hasNextBooking, beyondUsual,
});

describe("the Clients table follow-up cell", () => {
  it("says None when the client is booked and inside their usual interval", () => {
    expect(followUp(row(true, false))).toBe("None");
  });
  it("names each reason to follow up", () => {
    expect(followUp(row(false, true))).toBe("No next booking, Beyond usual interval");
  });
  it("says Not available when the next booking could not be read", () => {
    expect(followUp(row(null, null))).toBe("Not available");
  });
});
