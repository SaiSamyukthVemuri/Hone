import { describe, expect, it } from "vitest";
import { visitBalance, type VisitLedger } from "@/lib/billing/visit-payments-core";

const ledger = {
  studioLive: true,
  cardAssumesLive: true,
  bill: { id: "bill", totalCents: 10000, currency: "cad", referenceFeeCents: 10000, feeAdjustmentReason: null, createdAt: "2026-12-13T10:00:00Z" },
  cards: [{ kind: "card", id: "card", amountCents: 4000, status: "succeeded", at: "2026-12-13T10:01:00Z", platformFeeCents: null }],
  externals: [],
  refunds: [],
} satisfies VisitLedger;

describe("collecting the rest of a visit during a card price reduction", () => {
  it.each([
    { status: "pending_stripe", billed: 9000, returned: 0 },
    { status: "succeeded", billed: 9000, returned: 1000 },
    { status: "failed", billed: 10000, returned: 0 },
  ] as const)("keeps 6,000 cents due when the refund is $status", ({ status, billed, returned }) => {
    const balance = visitBalance({
      ...ledger,
      bill: { ...ledger.bill, totalCents: billed },
      refunds: [{ id: "refund", amountCents: 1000, kind: "price_reduction", status, attemptId: "card", externalPaymentId: null, reason: "Synthetic refund", at: "2026-12-13T10:02:00Z", platformFeeReturnedCents: null }],
    });
    expect(balance).toMatchObject({ totalCents: billed, collectableCents: 6000, cardCollectableCents: 6000, owedCents: 6000, refundedCents: returned });
  });
});
