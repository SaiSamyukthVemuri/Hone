import { afterEach, describe, expect, it, vi } from "vitest";
import { canCarryPlatformFee, computePlatformFeeCents, needsPlatformFee, PLATFORM_FEE_BPS, PLATFORM_FEE_READ_LIMIT_MS, withinPlatformFeeReadLimit } from "@/lib/billing/platform-fee";
import { feeReturnsAgree, feeShareOfRefunds, planFeeReturns, type FeeReturnOnPayment, type RefundOnPayment } from "@/lib/billing/platform-fee-returns";

describe("the 0.5% fee", () => {
  it.each([
    [10000, 50], [22500, 113], [12000, 60], [9999, 50], [9900, 50], [9899, 49], [100, 1], [99, 0], [1, 0], [0, 0], [-100, 0], [100.5, 0],
  ])("%i cents carries %i", (amount, fee) => expect(computePlatformFeeCents(amount, PLATFORM_FEE_BPS)).toBe(fee));
  it("never above 50 basis points", () => {
    for (const bps of [51, 500, 0, -1, 1.5, Number.NaN]) expect(computePlatformFeeCents(10000, bps)).toBe(0);
  });
});

describe("which payments", () => {
  const paid = { charge_reason: "session_payment", currency: "usd", amount_cents: 10000 };
  it("a treatment payment in USD or CAD can carry the fee; a late cancellation, a no-show and another currency cannot", () => {
    expect([paid, { ...paid, currency: "cad" }].map(canCarryPlatformFee)).toEqual([true, true]);
    for (const over of [{ currency: "eur" }, { currency: null }, { charge_reason: "late_cancellation_fee" }, { charge_reason: "no_show_fee" }]) expect(canCarryPlatformFee({ ...paid, ...over })).toBe(false);
  });
  it("only a live US treatment payment is refused without it", () => {
    expect(needsPlatformFee(paid, true)).toBe(true);
    expect([needsPlatformFee(paid, false), needsPlatformFee({ ...paid, currency: "cad" }, true), needsPlatformFee({ ...paid, charge_reason: "no_show_fee" }, true)]).toEqual([false, false, false]);
  });
});

describe("the time limit of a fee read", () => {
  afterEach(() => vi.useRealTimers());
  it("an answer in time is the answer; no answer is an error after two seconds", async () => {
    expect(await withinPlatformFeeReadLimit(Promise.resolve(7))).toBe(7);
    vi.useFakeTimers();
    const late = expect(withinPlatformFeeReadLimit(new Promise(() => undefined))).rejects.toThrow("platform_fee_read_timeout");
    await vi.advanceTimersByTimeAsync(PLATFORM_FEE_READ_LIMIT_MS);
    await late;
    expect(PLATFORM_FEE_READ_LIMIT_MS).toBeLessThanOrEqual(2000);
    expect(vi.getTimerCount()).toBe(0);
  });
});

const refund = (id: string, amountCents: number, byHone: boolean, over: Partial<RefundOnPayment> = {}): RefundOnPayment => ({ id, amountCents, created: Number(id.slice(1)), status: "succeeded", byHone, ...over });
const ret = (id: string, amountCents: number, forRefundId: string | null): FeeReturnOnPayment => ({ id, amountCents, created: 1, forRefundId });

describe("the part of the fee that goes back", () => {
  it("a full refund returns the whole fee, half returns half, half a cent rounds up on the running total", () => {
    expect(feeShareOfRefunds(50, 10000, 10000)).toBe(50);
    expect(feeShareOfRefunds(50, 10000, 5000)).toBe(25);
    expect(feeShareOfRefunds(113, 22500, 11250)).toBe(57);
    expect(feeShareOfRefunds(50, 10000, 0)).toBe(0);
  });
  it("any split of a payment into Dashboard refunds returns exactly the whole fee, and never more on the way", () => {
    for (const parts of [[3333, 3333, 3334], [1, 9999], [9999, 1], Array(100).fill(100), [7, 11, 13, 9969]]) {
      const refunds: RefundOnPayment[] = []; const returns: FeeReturnOnPayment[] = []; let refunded = 0;
      parts.forEach((amount: number, i: number) => {
        refunded += amount;
        refunds.push(refund(`r${i + 1}`, amount, false));
        const plan = planFeeReturns({ feeCents: 50, paidCents: 10000, refunds, returns });
        if (plan.kind !== "ready") throw new Error("must not wait");
        for (const s of plan.send) returns.push(ret(`f_${s.refundId}`, s.amountCents, s.refundId));
        expect(returns.reduce((n, f) => n + f.amountCents, 0)).toBe(feeShareOfRefunds(50, 10000, refunded));
      });
      expect(returns.reduce((n, f) => n + f.amountCents, 0)).toBe(50);
    }
  });
  it("a refund made by Hone never gets a second part, and is waited for while Stripe does not show its part", () => {
    const refunds = [refund("r1", 5000, true)];
    expect(planFeeReturns({ feeCents: 50, paidCents: 10000, refunds, returns: [] })).toEqual({ kind: "wait" });
    expect(planFeeReturns({ feeCents: 50, paidCents: 10000, refunds, returns: [ret("f1", 25, null)] })).toEqual({ kind: "ready", send: [], targetCents: 25, complete: false });
  });
  it("the last Dashboard refund of a complete refund also returns the cents Stripe rounded away before it", () => {
    // Stripe returned 16 of 16.67 for Hone's part.
    expect(planFeeReturns({ feeCents: 50, paidCents: 10000, refunds: [refund("r1", 3333, true), refund("r2", 6667, false)], returns: [ret("f1", 16, null)] }))
      .toEqual({ kind: "ready", send: [{ refundId: "r2", amountCents: 34 }], targetCents: 50, complete: true });
  });
  it("a pending Dashboard refund sends nothing yet; a failed one never counts", () => {
    expect(planFeeReturns({ feeCents: 50, paidCents: 10000, refunds: [refund("r1", 5000, false, { status: "pending" }), refund("r2", 5000, false)], returns: [] }))
      .toEqual({ kind: "ready", send: [{ refundId: "r2", amountCents: 25 }], targetCents: 50, complete: true });
    expect(planFeeReturns({ feeCents: 50, paidCents: 10000, refunds: [refund("r1", 5000, false, { status: "failed" })], returns: [] })).toEqual({ kind: "ready", send: [], targetCents: 0, complete: false });
  });
  it("one cent for each refund is rounding; a completely refunded payment must match to the cent", () => {
    expect(feeReturnsAgree({ feeCents: 113, targetCents: 57, returnedCents: 56, refundCount: 1, complete: false })).toBe(true);
    expect(feeReturnsAgree({ feeCents: 113, targetCents: 57, returnedCents: 55, refundCount: 1, complete: false })).toBe(false);
    expect(feeReturnsAgree({ feeCents: 113, targetCents: 113, returnedCents: 112, refundCount: 3, complete: true })).toBe(false);
  });
  it("almost all refunded in small parts, each rounded by Stripe on its own: a cent less is rounding, not a difference", () => {
    // Both sandboxes: 0.50 of 100.00 returns 0 of a 50 cent fee, 99.50 returns 50. So 0.50 + 0.50 + 98.50 returns 49 while the whole sum rounds to 50.
    const refunds = [refund("r1", 50, true), refund("r2", 50, true), refund("r3", 9850, true)];
    const plan = planFeeReturns({ feeCents: 50, paidCents: 10000, refunds, returns: [ret("f3", 49, null)] });
    expect(plan).toEqual({ kind: "ready", send: [], targetCents: 50, complete: false });
    expect(feeReturnsAgree({ feeCents: 50, targetCents: 50, returnedCents: 49, refundCount: 3, complete: false })).toBe(true);
  });
});
