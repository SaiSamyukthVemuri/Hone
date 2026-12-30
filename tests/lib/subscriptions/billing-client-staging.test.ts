import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBillingStripeClient } from "@/lib/subscriptions/billing-client";

const { constructed } = vi.hoisted(() => ({ constructed: vi.fn() }));
vi.mock("stripe", () => ({
  default: class {
    on = vi.fn();
    constructor() {
      constructed();
    }
  },
}));

describe("subscription client on the Kappa acceptance deployment", () => {
  beforeEach(() => {
    constructed.mockClear();
    vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", "true");
  });

  afterEach(() => { vi.unstubAllEnvs(); });

  it.each(["sk", "rk"])("refuses a live %s before constructing a client even with an account", (prefix) => {
    expect(() => createBillingStripeClient({
      HONE_BILLING_STRIPE_SECRET_KEY: prefix + "_live_fixture",
      HONE_BILLING_ACCOUNT_ID: "acct_fixture",
    })).toThrow("Kappa requires a Stripe test-mode billing key");
    expect(constructed).not.toHaveBeenCalled();
  });

  it.each(["", "unknown", "example_test_fixture", " sk_test_fixture"])("rejects malformed or missing configuration %j", (value) => {
    expect(() => createBillingStripeClient({ HONE_BILLING_STRIPE_SECRET_KEY: value })).toThrow();
    expect(constructed).not.toHaveBeenCalled();
  });

  it.each(["sk", "rk"])("retains the existing test-only %s path", (prefix) => {
    createBillingStripeClient({ HONE_BILLING_STRIPE_SECRET_KEY: prefix + "_test_fixture" });
    expect(constructed).toHaveBeenCalledOnce();
  });
});
