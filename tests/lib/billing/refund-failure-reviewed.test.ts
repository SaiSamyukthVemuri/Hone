import { describe, expect, it } from "vitest";
import {
  billedRefundAnswer, commandNote, historyLines, historyStatusText, refundReviewedLabel, refundsNeedingReview, refundsReviewed,
  type LedgerRefund, type VisitLedger,
} from "@/lib/billing/visit-payments-core";
import { billedRefundReviewedNote } from "@/lib/billing/appointment-payment-state";

const MARK = { by: "Ana Owner", on: "Dec 4, 2026" };
const counted = () => true;

function refund(id: string, status: LedgerRefund["status"], attemptId: string | null, at: string, reviewed?: typeof MARK): LedgerRefund {
  return { id, amountCents: 1000, kind: "payment_reversal", status, attemptId, externalPaymentId: attemptId ? null : "ext_1", reason: "", at, platformFeeReturnedCents: null, ...(reviewed ? { reviewed } : {}) };
}
function ledger(refunds: LedgerRefund[]): VisitLedger {
  return { studioLive: true, cardAssumesLive: true, bill: null, cards: [], externals: [], refunds, reviewOpen: false, reviews: [] } as VisitLedger;
}

describe("Sam, 7 Dec: an owner marks a failed refund reviewed", () => {
  it("the label names who and when", () => {
    expect(refundReviewedLabel(MARK)).toBe("Refund reviewed by Ana Owner on Dec 4, 2026");
  });

  it("the shared rule no longer counts a reviewed failure as needing review, and reports it as reviewed", () => {
    const rs = [refund("a", "failed", "card_1", "2026-12-02", MARK)];
    expect(refundsNeedingReview(rs, counted).size).toBe(0);
    expect([...refundsReviewed(rs, counted)].map((r) => r.id)).toEqual(["a"]);
    expect(billedRefundAnswer(rs)).toBeNull();
  });

  it("a later failure on the same payment needs review again, and the earlier mark stops showing", () => {
    const rs = [refund("a", "failed", "card_1", "2026-12-02", MARK), refund("b", "failed", "card_1", "2026-12-03")];
    expect([...refundsNeedingReview(rs, counted)].map((r) => r.id)).toEqual(["b"]);
    expect(refundsReviewed(rs, counted).size).toBe(0);
    expect(billedRefundAnswer(rs)).toBe("refund_needs_review");
  });

  it("an unreviewed failure on one payment outranks a reviewed one on another: the row says needs review and carries no reviewed note", () => {
    const rs = [refund("a", "failed", "card_1", "2026-12-02", MARK), refund("b", "failed", "card_2", "2026-12-03")];
    expect(billedRefundAnswer(rs)).toBe("refund_needs_review");
    expect(billedRefundReviewedNote({ totalCents: 0, currency: "cad", externals: [], refunds: rs })).toBeNull();
  });

  it("the row's note is the reviewed label when nothing needs review", () => {
    const rs = [refund("a", "failed", "card_1", "2026-12-02", MARK)];
    expect(billedRefundReviewedNote({ totalCents: 0, currency: "cad", externals: [], refunds: rs })).toBe("Refund reviewed by Ana Owner on Dec 4, 2026");
    expect(billedRefundReviewedNote({ totalCents: 0, currency: "cad", externals: [], refunds: [refund("a", "failed", "card_1", "2026-12-02")] })).toBeNull();
  });

  it("the panel keeps the failed refund in the history and shows who reviewed it", () => {
    const lines = historyLines(ledger([refund("a", "failed", "card_1", "2026-12-02", MARK), refund("b", "failed", "card_2", "2026-12-03")]));
    expect(lines.map((l) => [l.key, l.status, historyStatusText(l)])).toEqual([
      ["refund:a", "refund_reviewed", "Refund reviewed by Ana Owner on Dec 4, 2026"],
      ["refund:b", "refund_needs_review", "Refund needs review"],
    ]);
  });

  it("the command's answers read plainly", () => {
    expect(commandNote("reviewed")).toEqual({ tone: "ok", message: "Marked reviewed." });
    expect(commandNote("already_reviewed").tone).toBe("info");
    expect(commandNote("not_failed").tone).toBe("blocked");
  });
});
