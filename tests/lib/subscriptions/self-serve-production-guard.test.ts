import { describe, expect, it } from "vitest";
import { isSelfServeCheckoutEnabled } from "@/lib/subscriptions/plans";

// HON-184 / AUD1878-01. Subscription billing is test-mode only, so self-serve must not switch on at Hone's canonical
// production address with a test key: it would provision real studios for Stripe test cards. The guard keys on the
// address the deployment serves, not on VERCEL_ENV, because staging also deploys with --prod.

const ON = { HONE_SELF_SERVE_CHECKOUT_ENABLED: "true" } as const;
const TEST_KEY = { HONE_BILLING_STRIPE_SECRET_KEY: "sk_test_abc" } as const;
const LIVE_KEY = { HONE_BILLING_STRIPE_SECRET_KEY: "sk_live_abc" } as const;

describe("self-serve at Hone's canonical production address", () => {
  it.each([
    ["the app origin", { NEXT_PUBLIC_APP_ORIGIN: "https://hone.care" }],
    ["the app origin with a trailing slash", { NEXT_PUBLIC_APP_ORIGIN: "https://hone.care/" }],
    ["the www app origin", { NEXT_PUBLIC_APP_ORIGIN: "https://www.hone.care" }],
    ["the upper-case app origin", { NEXT_PUBLIC_APP_ORIGIN: "https://HONE.care" }],
    ["Vercel's production domain for the project", { VERCEL_PROJECT_PRODUCTION_URL: "hone.care" }],
    ["either signal, even when the other names staging", { NEXT_PUBLIC_APP_ORIGIN: "https://staging.hone.care", VERCEL_PROJECT_PRODUCTION_URL: "hone.care" }],
    ["the app origin with a trailing dot", { NEXT_PUBLIC_APP_ORIGIN: "https://hone.care." }],
    ["Vercel's production domain with a trailing dot", { VERCEL_PROJECT_PRODUCTION_URL: "hone.care." }],
    ["nothing at all, on Vercel production (fails closed)", { VERCEL: "1", VERCEL_ENV: "production" }],
    ["nothing usable at all, on Vercel (fails closed)", { VERCEL: "1", NEXT_PUBLIC_APP_ORIGIN: "not a url" }],
    ["the app origin, even on a preview", { VERCEL: "1", VERCEL_ENV: "preview", NEXT_PUBLIC_APP_ORIGIN: "https://hone.care" }],
  ])("is refused with a test key, named by %s", (_label, where) => {
    expect(isSelfServeCheckoutEnabled({ ...ON, ...TEST_KEY, ...where })).toBe(false);
  });

  it("is refused with no billing key at all", () => {
    expect(isSelfServeCheckoutEnabled({ ...ON, NEXT_PUBLIC_APP_ORIGIN: "https://hone.care" })).toBe(false);
  });

  it("is refused with any key that is not a live key", () => {
    for (const key of ["rk_test_x", "sk_x", "pk_live_x", " sk_live_x"]) {
      expect(isSelfServeCheckoutEnabled({ ...ON, NEXT_PUBLIC_APP_ORIGIN: "https://hone.care", HONE_BILLING_STRIPE_SECRET_KEY: key }), key).toBe(false);
    }
  });

  it("is allowed with a live key and the bot check, never with the live key alone", () => {
    const production = { ...ON, ...LIVE_KEY, NEXT_PUBLIC_APP_ORIGIN: "https://hone.care" };
    const BOT_CHECK = { HONE_TURNSTILE_SITE_KEY: "0x4AAAAAAAfixturefixture01" };
    expect(isSelfServeCheckoutEnabled(production)).toBe(false);
    expect(isSelfServeCheckoutEnabled({ ...production, ...BOT_CHECK })).toBe(true);
    expect(isSelfServeCheckoutEnabled({ ...production, ...BOT_CHECK, HONE_BILLING_STRIPE_SECRET_KEY: "rk_live_abc" })).toBe(true);
  });
});

describe("CONTROL: everywhere else the flag alone decides", () => {
  it.each([
    // Staging is assumed to be a separate Vercel project, so its production domain is staging's own.
    ["staging deployed with --prod", { VERCEL: "1", VERCEL_ENV: "production", NEXT_PUBLIC_APP_ORIGIN: "https://staging.hone.care", VERCEL_PROJECT_PRODUCTION_URL: "staging.hone.care" }],
    ["local development", {}],
    ["a lookalike host", { NEXT_PUBLIC_APP_ORIGIN: "https://hone.care.example.test" }],
  ])("%s with a test key is allowed when the flag is on", (_label, where) => {
    expect(isSelfServeCheckoutEnabled({ ...ON, ...TEST_KEY, ...where })).toBe(true);
  });

  it.each(["sk_test_abc", "sk_live_abc", "rk_live_abc"])("a preview never sells, with the flag on and the key %s", (key) => {
    const preview = { VERCEL: "1", VERCEL_ENV: "preview", VERCEL_URL: "hone-git-x.vercel.app", VERCEL_PROJECT_PRODUCTION_URL: "hone.care" };
    expect(isSelfServeCheckoutEnabled({ ...ON, HONE_BILLING_STRIPE_SECRET_KEY: key, ...preview })).toBe(false);
  });

  it("the flag off is off everywhere", () => {
    expect(isSelfServeCheckoutEnabled({ ...TEST_KEY, NEXT_PUBLIC_APP_ORIGIN: "https://staging.hone.care" })).toBe(false);
    expect(isSelfServeCheckoutEnabled({ ...LIVE_KEY, NEXT_PUBLIC_APP_ORIGIN: "https://hone.care" })).toBe(false);
  });
});
