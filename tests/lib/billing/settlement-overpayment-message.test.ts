import { describe, expect, it } from "vitest";
import { SETTLEMENT_RESULT_MESSAGE, type SettlementResultCode } from "@/lib/billing/settlement-types";

describe("F27-04: an amount above the price plus its tax", () => {
  it("is explained in plain words with the ways forward, so it never reads as a generic failure", () => {
    const code: SettlementResultCode = "exceeds_taxed_total" as SettlementResultCode;
    const message = SETTLEMENT_RESULT_MESSAGE[code];
    expect(message).toMatch(/more than the price plus tax/);
    expect(message).toMatch(/change the price/i);
    expect(message).toMatch(/refund/i);
  });
});
