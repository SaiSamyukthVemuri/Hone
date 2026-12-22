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
  it("an untaxed fee, an external payment or a refund without reversal makes tax unknown", () => {
    expect(recordedVisitTax(ev.get("fee"), { grossCollectedCents: 2500, refundsCents: 0 })).toBeNull();
    expect(recordedVisitTax(ev.get("mixed"), { grossCollectedCents: 3000, refundsCents: 0 })).toBeNull();
    expect(recordedVisitTax({ ...NO_TAX_EVIDENCE, taxedAmountCents: 11300, taxCents: 1300, refundedCents: 11300, refundsWithoutReversal: 1 }, { grossCollectedCents: 11300, refundsCents: 11300 })).toBeNull();
  });
  it("a full card refund with no refund row (legacy path) leaves tax unknown", () => {
    expect(recordedVisitTax({ ...NO_TAX_EVIDENCE, taxedAmountCents: 11300, taxCents: 1300 }, { grossCollectedCents: 11300, refundsCents: 11300 })).toBeNull();
  });
  it("evidence that doesn't add up to the Statement's amount is not trusted", () => {
    expect(recordedVisitTax({ ...NO_TAX_EVIDENCE, taxedAmountCents: 22600, taxCents: 2600 }, { grossCollectedCents: 11300, refundsCents: 0 })).toBeNull();
  });
  it("a visit with no money has no tax", () => {
    expect(recordedVisitTax(undefined, { grossCollectedCents: 0, refundsCents: 0 })).toBe(0);
  });
});
