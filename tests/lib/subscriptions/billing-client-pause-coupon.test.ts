import Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBillingStripeClient } from "@/lib/subscriptions/billing-client";

// Synthetic ids; no request leaves the process.
const subscriptions = Object.getPrototypeOf(new Stripe("sk_test_unit").subscriptions);
const update = vi.fn();
const retrieve = vi.fn();
beforeEach(() => {
  vi.spyOn(subscriptions, "update").mockImplementation(update);
  vi.spyOn(subscriptions, "retrieve").mockImplementation(retrieve);
});
afterEach(() => {
  vi.restoreAllMocks();
  update.mockReset();
  retrieve.mockReset();
});
const client = createBillingStripeClient({ HONE_BILLING_STRIPE_SECRET_KEY: "sk_test_unit" });
const withCoupons = (...coupons: unknown[]) => ({ id: "sub_1", discounts: coupons.map((coupon, i) => ({ id: "di_" + i, source: { type: "coupon", coupon } })) });

describe("a pause", () => {
  it("voids the invoices of the pause and answers what Stripe now says", async () => {
    update.mockResolvedValueOnce({ pause_collection: { behavior: "void" } }).mockResolvedValueOnce({ pause_collection: null });
    expect(await client.setPause("sub_1", true, "pause-1")).toBe(true);
    expect(await client.setPause("sub_1", false, "resume-1")).toBe(false);
    expect(update.mock.calls).toEqual([
      ["sub_1", { pause_collection: { behavior: "void" } }, { idempotencyKey: "pause-1" }],
      ["sub_1", { pause_collection: "" }, { idempotencyKey: "resume-1" }],
    ]);
  });
});

describe("one coupon", () => {
  it.each([
    ["the coupon is there already", "one", withCoupons("one")],
    ["the coupon is there already, as an object", "one", withCoupons({ id: "one" })],
    ["no coupon is wanted and none is there", null, withCoupons()],
  ])("%s: nothing is sent, so its months do not start again", async (_name, coupon, now) => {
    retrieve.mockResolvedValue(now);
    expect(await client.setOneCoupon("sub_1", coupon, "key")).toBe(true);
    expect(retrieve).toHaveBeenCalledWith("sub_1", { expand: ["discounts"] });
    expect(update).not.toHaveBeenCalled();
  });

  it.each([
    ["set", "one", withCoupons(), withCoupons("one"), [{ coupon: "one" }], true],
    ["put in place of another", "one", withCoupons("two"), withCoupons("one"), [{ coupon: "one" }], true],
    ["put in place of two", "one", withCoupons("one", "two"), withCoupons("one"), [{ coupon: "one" }], true],
    ["taken away", null, withCoupons("two"), withCoupons(), "", true],
    ["not believed when Stripe answers with another", "one", withCoupons(), withCoupons("two"), [{ coupon: "one" }], false],
    ["not believed gone when one is left", null, withCoupons("two"), withCoupons("two"), "", false],
  ])("is %s", async (_name, coupon, before, after, discounts, answer) => {
    retrieve.mockResolvedValue(before);
    update.mockResolvedValue(after);
    expect(await client.setOneCoupon("sub_1", coupon, "key")).toBe(answer);
    expect(update.mock.calls).toEqual([["sub_1", { discounts, expand: ["discounts"] }, { idempotencyKey: "key" }]]);
  });
});

describe("both", () => {
  it.each(["sk_live_unit", "rk_live_unit"])("refuse the key %s before anything is sent", async (key) => {
    const other = createBillingStripeClient({ HONE_BILLING_STRIPE_SECRET_KEY: key, HONE_BILLING_ACCOUNT_ID: "acct_1" });
    await expect(other.setPause("sub_1", true, "key")).rejects.toThrow("Only in Stripe test mode");
    await expect(other.setOneCoupon("sub_1", "one", "key")).rejects.toThrow("Only in Stripe test mode");
    expect([update.mock.calls, retrieve.mock.calls]).toEqual([[], []]);
  });

  it("let Stripe's own error through", async () => {
    const refused = new Stripe.errors.StripeInvalidRequestError({ type: "invalid_request_error", message: "refused" });
    update.mockRejectedValue(refused);
    retrieve.mockResolvedValue(withCoupons());
    await expect(client.setPause("sub_1", true, "key")).rejects.toBe(refused);
    await expect(client.setOneCoupon("sub_1", "one", "key")).rejects.toBe(refused);
  });
});
