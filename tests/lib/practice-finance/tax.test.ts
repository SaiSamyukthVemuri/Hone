import { describe, expect, it } from "vitest";

import { NO_TAX_EVIDENCE, recordedVisitTax, taxEvidenceByVisit } from "@/lib/practice-finance/tax";

describe("tax evidence from Hone's recorded tax columns", () => {
  const rows = {
    charges: [
      { appointmentId: "card", status: "succeeded", livemode: true, amountCents: 11300, taxSettingsId: "t1", taxCents: 1300 },
      { appointmentId: "card", status: "failed", livemode: true, amountCents: 11300, taxSettingsId: null, taxCents: null },
      { appointmentId: "test", status: "succeeded", livemode: false, amountCents: 5000, taxSettingsId: null, taxCents: null },
      { appointmentId: "fee", status: "succeeded", livemode: true, amountCents: 2500, taxSettingsId: null, taxCents: null },
    ],
    settlements: [
      { appointmentId: "cash", method: "paid_cash", amountCents: 5650, taxSettingsId: "t1", taxCents: 650 },
      { appointmentId: "cash", method: "still_owes", amountCents: null, taxSettingsId: null, taxCents: null },
    ],
    externalPayments: [{ appointmentId: "mixed", state: "confirmed", amountCents: 3000 }],
    refunds: [
      { appointmentId: "card", status: "succeeded", legacy: false, amountCents: 5650, reversedTaxCents: 650 },
      { appointmentId: "cash", status: "failed", legacy: false, amountCents: 100, reversedTaxCents: null },
    ],
  };
  const ev = taxEvidenceByVisit(rows);

  it("counts succeeded live charges and paid settlements, and ignores failed and test charges", () => {
    expect(ev.get("card")).toMatchObject({ taxedAmountCents: 11300, taxCents: 1300, untaxedRows: 0, refundedCents: 5650, reversedTaxCents: 650 });
    expect(ev.get("test")).toBeUndefined();
    expect(ev.get("cash")).toMatchObject({ taxedAmountCents: 5650, taxCents: 650, refundedCents: 0 });
  });
  it("partial refund with recorded reversal gives net recorded tax", () => {
    expect(recordedVisitTax(ev.get("card"), { grossCollectedCents: 11300, refundsCents: 5650 })).toBe(650);
  });
  it("an untaxed session payment, an external payment or a part refund without reversal makes tax unknown", () => {
    expect(recordedVisitTax(ev.get("fee"), { grossCollectedCents: 2500, refundsCents: 0 })).toBeNull();
    expect(recordedVisitTax(ev.get("mixed"), { grossCollectedCents: 3000, refundsCents: 0 })).toBeNull();
    expect(recordedVisitTax({ ...NO_TAX_EVIDENCE, taxedAmountCents: 11300, taxCents: 1300, refundedCents: 5650, refundsWithoutReversal: 1 }, { grossCollectedCents: 11300, refundsCents: 5650 })).toBeNull();
  });
  // docs/decisions/studio-taxes-configured-rates.md: a fully refunded card payment reverses exactly its recorded tax, with no reversal row.
  it("money returned in full keeps no tax, with or without a refund row", () => {
    const paid = { ...NO_TAX_EVIDENCE, taxedAmountCents: 11300, taxCents: 1300 };
    expect(recordedVisitTax(paid, { grossCollectedCents: 11300, refundsCents: 11300 })).toBe(0);
    expect(recordedVisitTax({ ...paid, refundedCents: 11300, refundsWithoutReversal: 1 }, { grossCollectedCents: 11300, refundsCents: 11300 })).toBe(0);
  });
  it("a refund still being checked leaves tax unknown even when the refunds look complete", () => {
    expect(recordedVisitTax({ ...NO_TAX_EVIDENCE, taxedAmountCents: 11300, taxCents: 1300 }, { grossCollectedCents: 11300, refundsCents: 11300, unresolvedCount: 1 })).toBeNull();
  });
  // Same decision record: cancellation and no-show fees stay untaxed.
  it("a no-show or cancellation fee has no tax, alone, refunded, or beside a taxed payment", () => {
    expect(recordedVisitTax(ev.get("fee"), { grossCollectedCents: 2500, refundsCents: 0, feeCollectedCents: 2500 })).toBe(0);
    expect(recordedVisitTax(ev.get("fee"), { grossCollectedCents: 2500, refundsCents: 2500, feeCollectedCents: 2500, feeRefundsCents: 2500 })).toBe(0);
    const both = { ...NO_TAX_EVIDENCE, taxedAmountCents: 11300, taxCents: 1300, untaxedCardCents: 2500 };
    expect(recordedVisitTax(both, { grossCollectedCents: 13800, refundsCents: 0, feeCollectedCents: 2500 })).toBe(1300);
    expect(recordedVisitTax(both, { grossCollectedCents: 13800, refundsCents: 2500, feeCollectedCents: 2500, feeRefundsCents: 2500 })).toBe(1300);
  });
  it("a fee does not hide a session payment with no recorded tax", () => {
    expect(recordedVisitTax({ ...NO_TAX_EVIDENCE, untaxedCardCents: 13800 }, { grossCollectedCents: 13800, refundsCents: 0, feeCollectedCents: 2500 })).toBeNull();
    expect(recordedVisitTax({ ...NO_TAX_EVIDENCE, taxedAmountCents: 11300, taxCents: 1300, untaxedCardCents: 7500 }, { grossCollectedCents: 13800, refundsCents: 0, feeCollectedCents: 2500 })).toBeNull();
  });
  it("evidence that doesn't add up to the Statement's amount is not trusted", () => {
    expect(recordedVisitTax({ ...NO_TAX_EVIDENCE, taxedAmountCents: 22600, taxCents: 2600 }, { grossCollectedCents: 11300, refundsCents: 0 })).toBeNull();
  });
  it("a visit with no money has no tax", () => {
    expect(recordedVisitTax(undefined, { grossCollectedCents: 0, refundsCents: 0 })).toBe(0);
  });
});
