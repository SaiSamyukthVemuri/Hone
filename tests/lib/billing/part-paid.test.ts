import { describe, expect, it } from "vitest";
import { partPaid, partPaidText, settledPayment } from "@/lib/billing/part-paid";

const HST = { subtotalCents: 10000, taxCents: 1300, lines: [{ label: "HST", taxCents: 1300 }] };
const settled = (over: Partial<Parameters<typeof settledPayment>[0]>) =>
  settledPayment({ method: "paid_cash", amountCents: 5000, quotedAmountCents: 10000, subtotalCents: 4425, feeTax: HST, otherCurrency: false, ...over });

describe("partPaid", () => {
  it("total is always paid plus waived plus balance owing", () => {
    const p = partPaid({ totalCents: 11300, owedCents: 5000, waivedCents: 1300 })!;
    expect(p.paidCents + p.waivedCents + p.owedCents).toBe(p.totalCents);
    expect(partPaidText(p)).toBe("Total $113.00 · Paid $50.00 · Waived $13.00 · Remaining balance $50.00");
  });
  it("nothing owed, nothing paid, or everything handed back is not a part payment", () => {
    expect(partPaid({ totalCents: 11300, owedCents: 0 })).toBeNull();
    expect(partPaid({ totalCents: 11300, owedCents: 11300 })).toBeNull();
    expect(partPaid({ totalCents: 11300, owedCents: 6300, returnedCents: 5000 })).toBeNull();
  });
});

describe("settledPayment", () => {
  it("$50.00 of $100.00 plus $13.00 recorded HST owes $63.00", () => {
    expect(settled({})).toMatchObject({ kind: "part", partPaid: { totalCents: 11300, paidCents: 5000, owedCents: 6300 } });
  });
  it("a record with no tax compares the plain fee", () => {
    expect(settled({ subtotalCents: null, feeTax: null })).toMatchObject({ kind: "part", partPaid: { totalCents: 10000, paidCents: 5000, owedCents: 5000 } });
  });
  it("another currency or unreadable recorded tax is not confirmed", () => {
    expect(settled({ otherCurrency: true })).toEqual({ kind: "not_confirmed" });
    expect(settled({ feeTax: null })).toEqual({ kind: "not_confirmed" });
  });
  it("paid in full, waived, marked still owing and a record with no fee claim no part payment", () => {
    expect(settled({ amountCents: 11300, subtotalCents: 10000 })).toEqual({ kind: "settled" });
    expect(settled({ method: "waived" })).toEqual({ kind: "settled" });
    expect(settled({ method: "still_owes" })).toEqual({ kind: "settled" });
    expect(settled({ quotedAmountCents: null })).toEqual({ kind: "settled" });
  });
  it("a collected outcome of $0.00 owes the whole fee", () => {
    expect(settled({ amountCents: 0, subtotalCents: 0 })).toEqual({ kind: "nothing_paid", totalCents: 11300 });
  });
});
