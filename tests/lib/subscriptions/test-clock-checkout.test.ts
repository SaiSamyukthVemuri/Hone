import Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBillingStripeClient } from "@/lib/subscriptions/billing-client";
import { createSubscriptionCheckout } from "@/lib/subscriptions/checkout-session";
import { isSubscriptionTestBuyer } from "@/lib/subscriptions/plans";
import { ENV_ON, SOLO_PRICE, fakeBilling, price } from "./helpers/fake-billing-client";

// Only the one test inbox buys on a Stripe test clock, so its renewal and a failed payment can be shown the same day.
const INBOX = "inbox@resend.dev";
const ENV = { ...ENV_ON, HONE_BILLING_TEST_RECIPIENT: INBOX };
const stripe = new Stripe("sk_test_unit");
const proto = (r: object) => Object.getPrototypeOf(r);
const clock = vi.fn();
const customer = vi.fn();
const session = vi.fn();
beforeEach(() => {
  vi.spyOn(proto(stripe.testHelpers.testClocks), "create").mockImplementation(clock);
  vi.spyOn(proto(stripe.customers), "create").mockImplementation(customer);
  vi.spyOn(proto(stripe.checkout.sessions), "create").mockImplementation(session);
  clock.mockResolvedValue({ id: "clock_1" });
  customer.mockResolvedValue({ id: "cus_1" });
  session.mockResolvedValue({ id: "cs_1", url: "https://checkout.stripe.test/1" });
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const mock of [clock, customer, session]) mock.mockReset();
});

const asked = async (email: string, env = ENV, restart?: { id: string; customer: string }) => {
  const client = fakeBilling({ prices: { [SOLO_PRICE]: price() } });
  const result = await createSubscriptionCheckout({ client, env, plan: "solo", user: { id: "user-1", email }, origin: "https://test.example", ...(restart ? { restart } : {}) });
  expect(result.ok).toBe(true);
  return client.calls.createCheckoutSession[0].testClock;
};

it("is asked for the test inbox only, and not for a restart", async () => {
  expect(await asked("Inbox@resend.dev")).toBe(true);
  expect(await asked("owner@example.test")).toBeUndefined();
  expect(await asked(INBOX, ENV_ON as typeof ENV)).toBeUndefined();
  expect(await asked(INBOX, ENV, { id: "r", customer: "cus_9" })).toBeUndefined();
});

it("never with a live key, or for an inbox that is not allowed", () => {
  expect(isSubscriptionTestBuyer(ENV, INBOX)).toBe(true);
  expect(isSubscriptionTestBuyer({ ...ENV, HONE_BILLING_STRIPE_SECRET_KEY: "sk_" + "live_unit" }, INBOX)).toBe(false);
  expect(isSubscriptionTestBuyer({ ...ENV, HONE_BILLING_TEST_RECIPIENT: "a@example.test" }, "a@example.test")).toBe(false);
  expect(isSubscriptionTestBuyer({ ...ENV, HONE_BILLING_TEST_RECIPIENT: "" }, "")).toBe(false);
});

describe("what Stripe is asked", () => {
  const params = {
    priceId: SOLO_PRICE, clientReferenceId: "user-1", customerEmail: INBOX, metadata: {}, successUrl: "https://a.test/s", cancelUrl: "https://a.test/c",
    expiresAt: 1_800_001_860, attemptId: "att", generation: 0,
  };
  const client = (key: string) => createBillingStripeClient({ HONE_BILLING_STRIPE_SECRET_KEY: key, HONE_BILLING_ACCOUNT_ID: "acct_unit" });

  it("makes a marked customer on a new clock and opens Checkout for it", async () => {
    await client("sk_test_unit").createCheckoutSession({ ...params, testClock: true });
    expect(customer.mock.calls[0][0]).toEqual({ email: INBOX, test_clock: "clock_1", metadata: { hone_test_customer: "1" } });
    expect(session.mock.calls[0][0]).toMatchObject({ customer: "cus_1", customer_update: { address: "auto", name: "auto" } });
    expect(session.mock.calls[0][0]).not.toHaveProperty("customer_email");
  });

  it("goes on without a clock when Stripe refuses one", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    clock.mockRejectedValue(new Error("no"));
    await client("sk_test_unit").createCheckoutSession({ ...params, testClock: true });
    expect(session.mock.calls[0][0]).toMatchObject({ customer_email: INBOX });
    expect(quiet).toHaveBeenCalledTimes(1);
  });

  it("CONTROL: a live key makes no clock and no customer, even when asked", async () => {
    await client("sk_" + "live_unit").createCheckoutSession({ ...params, testClock: true });
    expect([clock.mock.calls, customer.mock.calls]).toEqual([[], []]);
    expect(session.mock.calls[0][0]).toMatchObject({ customer_email: INBOX });
  });
});
