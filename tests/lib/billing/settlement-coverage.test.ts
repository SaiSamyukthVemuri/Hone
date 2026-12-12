import { describe, expect, it } from "vitest";
import { settlementCoverage } from "@/lib/billing/settlement-coverage";
describe("settlementCoverage", () => {
  it("full: collected equals or exceeds the quote", () => {
    expect(settlementCoverage("paid_cash", 10000, 10000)).toEqual({ kind: "full" });
    expect(settlementCoverage("paid_e_transfer", 12000, 10000)).toEqual({ kind: "full" });
  });
  it("part: collected is below the quote, with the shortfall", () => {
    expect(settlementCoverage("paid_cash", 2000, 10000)).toEqual({
      kind: "part", collectedCents: 2000, quotedCents: 10000, shortfallCents: 8000, beforeTax: false,
    });
    expect(settlementCoverage("paid_other_external", 0, 10000).kind).toBe("part");
  });
  it("unknown: no quote on record is never assumed full", () => {
    expect(settlementCoverage("paid_cash", 2000, null)).toEqual({ kind: "unknown" });
  });
  it("only money-collected methods are assessed", () => {
    expect(settlementCoverage("still_owes", 10000, 10000)).toEqual({ kind: "not_applicable" });
    expect(settlementCoverage("waived", 0, 10000)).toEqual({ kind: "not_applicable" });
  });
});
describe("settlementCoverage with tax: the pre-tax part of what was collected against the pre-tax quote", () => {
  it("$75.00 collected on an $80.00 visit at 10% ($68.18 before tax) is part paid, never full", () => {
    expect(settlementCoverage("paid_cash", 7500, 8000, 6818)).toEqual({
      kind: "part", collectedCents: 7500, quotedCents: 8000, shortfallCents: 1182, beforeTax: true,
    });
  });
  it("exactly $88.00 collected ($80.00 before tax) is paid in full", () => {
    expect(settlementCoverage("paid_cash", 8800, 8000, 8000)).toEqual({ kind: "full" });
  });
  it("one cent short of the taxed total is part paid (5 cents at 10% covers only 4 cents before tax)", () => {
    expect(settlementCoverage("paid_cash", 5, 5, 4).kind).toBe("part");
  });
});
