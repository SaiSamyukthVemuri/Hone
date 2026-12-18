import { describe, expect, it } from "vitest";
import { mayChargeAgainAfterFullRefund, splitOfferFor } from "@/lib/billing/charge-again";

const charged = {
  status: "succeeded", amountCents: 9000, refundStatus: null as string | null, refundAmountCents: null as number | null,
  stripeRefundStatus: null as string | null, stripeRefundId: null as string | null, cumulativeFullRefundVerified: false,
};
const refundedInFull = { ...charged, refundStatus: "succeeded", refundAmountCents: 9000, stripeRefundStatus: "succeeded", stripeRefundId: "re_1", cumulativeFullRefundVerified: true };
const base = { splitEnabled: true, billed: false, canRecord: true, settled: false, quotedAmountCents: 9000 };

describe("mayChargeAgainAfterFullRefund", () => {
  it("allows a new charge when the only card charge was refunded in full and Stripe confirmed it", () => {
    expect(mayChargeAgainAfterFullRefund([refundedInFull])).toBe(true);
    expect(mayChargeAgainAfterFullRefund([{ ...refundedInFull, cumulativeFullRefundVerified: false }])).toBe(true);
    expect(mayChargeAgainAfterFullRefund([refundedInFull, { ...charged, status: "failed" }, { ...charged, status: "cancelled" }])).toBe(true);
  });
  it("refuses a partly refunded charge", () => {
    expect(mayChargeAgainAfterFullRefund([{ ...refundedInFull, refundAmountCents: 3000, cumulativeFullRefundVerified: false }])).toBe(false);
  });
  it("refuses a refund Stripe has not confirmed", () => {
    expect(mayChargeAgainAfterFullRefund([{ ...refundedInFull, stripeRefundStatus: null, cumulativeFullRefundVerified: false }])).toBe(false);
    expect(mayChargeAgainAfterFullRefund([{ ...refundedInFull, refundStatus: "pending_stripe", stripeRefundStatus: "pending", cumulativeFullRefundVerified: false }])).toBe(false);
  });
  it("refuses while any attempt is prepared or in flight at Stripe (#2124)", () => {
    expect(mayChargeAgainAfterFullRefund([refundedInFull, { ...charged, status: "pending_stripe" }])).toBe(false);
    expect(mayChargeAgainAfterFullRefund([refundedInFull, { ...charged, status: "ready" }])).toBe(false);
  });
  it("refuses a visit that was never charged, or an unrefunded charge", () => {
    expect(mayChargeAgainAfterFullRefund([])).toBe(false);
    expect(mayChargeAgainAfterFullRefund([{ ...charged, status: "failed" }])).toBe(false);
    expect(mayChargeAgainAfterFullRefund([charged])).toBe(false);
  });
});

describe("splitOfferFor", () => {
  it("offers the ordinary split on an uncharged visit, unchanged", () => {
    expect(splitOfferFor({ ...base, attempts: [] })).toBe("split");
    expect(splitOfferFor({ ...base, attempts: null })).toBe("split");
  });
  it("offers a new charge on a visit whose charge was refunded in full", () => {
    expect(splitOfferFor({ ...base, attempts: [refundedInFull] })).toBe("charge_again");
  });
  it("offers nothing on a paid or partly refunded visit", () => {
    expect(splitOfferFor({ ...base, attempts: [charged] })).toBeNull();
    expect(splitOfferFor({ ...base, attempts: [{ ...refundedInFull, refundAmountCents: 3000, cumulativeFullRefundVerified: false }] })).toBeNull();
  });
  it("offers nothing while split payments is off for the studio (operator activation)", () => {
    expect(splitOfferFor({ ...base, splitEnabled: false, attempts: [refundedInFull] })).toBeNull();
  });
  it("offers nothing on a billed, settled, unpriced or non-recordable visit", () => {
    expect(splitOfferFor({ ...base, billed: true, attempts: [refundedInFull] })).toBeNull();
    expect(splitOfferFor({ ...base, settled: true, attempts: [refundedInFull] })).toBeNull();
    expect(splitOfferFor({ ...base, quotedAmountCents: 0, attempts: [refundedInFull] })).toBeNull();
    expect(splitOfferFor({ ...base, canRecord: false, attempts: [refundedInFull] })).toBeNull();
  });
});
