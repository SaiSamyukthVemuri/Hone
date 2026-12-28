import { describe, expect, it } from "vitest";
import { createSubscriptionCheckout } from "@/lib/subscriptions/checkout-session";
import {
  acceptanceListActive,
  checkoutAllowedFor,
  signupPageOpen,
} from "@/lib/subscriptions/plans";
import { SOLO_PRICE, fakeBilling, price } from "./helpers/fake-billing-client";

// AUD1878-01 composed with the acceptance list (HON-184 + HON-70). The production-address guard from #2127 covered
// only the public flag; the acceptance list and the restart checkout are checkout paths too, so each must refuse
// test-mode billing at Hone's canonical production address. Synthetic addresses only.

const buyer = "buyer+acceptance@example.test";
const LIST = { HONE_BILLING_ACCEPTANCE_EMAILS: buyer } as const;
const TEST_KEY = { HONE_BILLING_STRIPE_SECRET_KEY: "sk_test_abc" } as const;
const LIVE_KEY = { HONE_BILLING_STRIPE_SECRET_KEY: "sk_live_abc" } as const;
const SECRET = { HONE_BILLING_WEBHOOK_SECRET: "whsec_fixture" } as const;
const PRODUCTION = { ...SECRET, VERCEL: "1", VERCEL_ENV: "production", NEXT_PUBLIC_APP_ORIGIN: "https://hone.care" } as const;
const STAGING = {
  ...SECRET,
  VERCEL: "1",
  VERCEL_ENV: "production",
  NEXT_PUBLIC_APP_ORIGIN: "https://staging.hone.care",
  VERCEL_PROJECT_PRODUCTION_URL: "staging.hone.care",
} as const;

describe("the acceptance list at Hone's canonical production address", () => {
  it.each([
    ["a test key", TEST_KEY],
    ["no billing key", {}],
    ["a restricted test key", { HONE_BILLING_STRIPE_SECRET_KEY: "rk_test_abc" }],
    ["a publishable live key", { HONE_BILLING_STRIPE_SECRET_KEY: "pk_live_abc" }],
  ])("admits no one with %s", (_label, key) => {
    const env = { ...PRODUCTION, ...LIST, ...key };
    expect(checkoutAllowedFor(env, buyer)).toBe(false);
    expect(acceptanceListActive(env)).toBe(false);
    expect(signupPageOpen(env)).toBe(false);
  });

  it.each(["sk_live_abc", "rk_live_abc"])("admits the listed buyer with the live key %s", (key) => {
    const env = { ...PRODUCTION, ...LIST, HONE_BILLING_STRIPE_SECRET_KEY: key };
    expect(checkoutAllowedFor(env, buyer)).toBe(true);
    expect(signupPageOpen(env)).toBe(true);
  });

  it("CONTROL: staging deployed with --prod still honours the list with a test key", () => {
    expect(checkoutAllowedFor({ ...STAGING, ...LIST, ...TEST_KEY }, buyer)).toBe(true);
  });
});

describe("a restart checkout at Hone's canonical production address", () => {
  function restart(env: Record<string, string>) {
    return createSubscriptionCheckout({
      client: fakeBilling({ prices: { [SOLO_PRICE]: price() } }),
      env: { HONE_STRIPE_PRICE_SOLO: SOLO_PRICE, HONE_BILLING_RUNTIME_ENABLED: "true", ...env },
      plan: "solo",
      user: { id: "user-1", email: "owner@example.test" },
      origin: "https://hone.care",
      nowSeconds: 1_800_000_000,
      attemptId: "original",
      restart: { id: "replacement", customer: "cus_existing" },
    });
  }

  it("is refused with a test key", async () => {
    expect(await restart({ ...PRODUCTION, ...TEST_KEY })).toEqual({ ok: false, reason: "checkout_disabled" });
  });

  it("CONTROL: is not refused as disabled with a live key", async () => {
    const result = await restart({ ...PRODUCTION, ...LIVE_KEY });
    expect(result).not.toEqual({ ok: false, reason: "checkout_disabled" });
  });
});
