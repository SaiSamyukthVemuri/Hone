import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseStripeSecretKey, stripeSecretKeyBody } from "@/lib/stripe/key-shape";

vi.mock("server-only", () => ({}));

// Stripe restricted secret keys (rk_) are accepted wherever standard ones (sk_) are, and keep live and test strictly apart:
// rk_live_ gets every gate sk_live_ gets, rk_test_ is test like sk_test_. Keys are synthetic and built by concatenation.
const BODY = "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8S9t0";
const SK_TEST = "sk_test_" + BODY;
const SK_LIVE = "sk_live_" + BODY;
const RK_TEST = "rk_test_" + BODY;
const RK_LIVE = "rk_live_" + BODY;

describe("parseStripeSecretKey", () => {
  it("reads the mode and kind of each of the four secret-key prefixes", () => {
    expect(parseStripeSecretKey(SK_TEST)).toEqual({ mode: "test", kind: "standard" });
    expect(parseStripeSecretKey(SK_LIVE)).toEqual({ mode: "live", kind: "standard" });
    expect(parseStripeSecretKey(RK_TEST)).toEqual({ mode: "test", kind: "restricted" });
    expect(parseStripeSecretKey(RK_LIVE)).toEqual({ mode: "live", kind: "restricted" });
  });

  it("a bare or short live prefix is still live, so no live refusal can be dodged with a short body", () => {
    expect(parseStripeSecretKey("sk_live_")?.mode).toBe("live");
    expect(parseStripeSecretKey("rk_live_")?.mode).toBe("live");
    expect(parseStripeSecretKey("rk_live_x")?.mode).toBe("live");
  });

  it("refuses anything that is not a secret key", () => {
    for (const k of ["", "pk_test_" + BODY, "pk_live_" + BODY, "whsec_" + BODY, "rk_" + BODY, "sk_" + BODY, "RK_LIVE_" + BODY, "SK_LIVE_" + BODY, " rk_live_" + BODY, "acct_" + BODY]) {
      expect(parseStripeSecretKey(k), JSON.stringify(k.slice(0, 9))).toBeNull();
    }
  });

  it("stripeSecretKeyBody removes exactly the secret-key prefix and leaves anything else untouched", () => {
    for (const k of [SK_TEST, SK_LIVE, RK_TEST, RK_LIVE]) expect(stripeSecretKeyBody(k)).toBe(BODY);
    expect(stripeSecretKeyBody("pk_test_" + BODY)).toBe("pk_test_" + BODY);
  });
});

describe("the server's key gate treats a restricted key exactly like the standard key of its mode", () => {
  const KEYS = ["STRIPE_SECRET_KEY", "STRIPE_ALLOW_LIVE_MODE", "VERCEL_ENV"] as const;
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const k of KEYS) { saved[k] = process.env[k]; delete process.env[k]; }
    vi.resetModules();
  });
  afterEach(() => {
    for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  });
  const server = () => import("@/lib/stripe/server");

  it("a test key, standard or restricted, is accepted in every environment, with or without the live opt-in", async () => {
    const { assertStripeKeyAllowed } = await server();
    for (const vercelEnv of [undefined, "production", "preview", "development"]) {
      for (const allow of [undefined, "true"]) {
        if (vercelEnv === undefined) delete process.env.VERCEL_ENV; else process.env.VERCEL_ENV = vercelEnv;
        if (allow === undefined) delete process.env.STRIPE_ALLOW_LIVE_MODE; else process.env.STRIPE_ALLOW_LIVE_MODE = allow;
        for (const k of [SK_TEST, RK_TEST]) expect(() => assertStripeKeyAllowed(k), `${k.slice(0, 8)} ${vercelEnv} ${allow}`).not.toThrow();
      }
    }
  });

  it("a live key, standard or restricted, needs STRIPE_ALLOW_LIVE_MODE exactly 'true'", async () => {
    const { assertStripeKeyAllowed } = await server();
    for (const vercelEnv of [undefined, "production"]) {
      if (vercelEnv === undefined) delete process.env.VERCEL_ENV; else process.env.VERCEL_ENV = vercelEnv;
      for (const allow of [undefined, "false", "TRUE", "1"]) {
        if (allow === undefined) delete process.env.STRIPE_ALLOW_LIVE_MODE; else process.env.STRIPE_ALLOW_LIVE_MODE = allow;
        for (const k of [SK_LIVE, RK_LIVE]) expect(() => assertStripeKeyAllowed(k), `${k.slice(0, 8)} ${vercelEnv} ${allow}`).toThrow(/live mode is disabled/i);
      }
      process.env.STRIPE_ALLOW_LIVE_MODE = "true";
      for (const k of [SK_LIVE, RK_LIVE]) expect(() => assertStripeKeyAllowed(k), `${k.slice(0, 8)} ${vercelEnv}`).not.toThrow();
    }
  });

  it("a live key, standard or restricted, is never accepted in preview or development, even with the opt-in", async () => {
    const { assertStripeKeyAllowed } = await server();
    process.env.STRIPE_ALLOW_LIVE_MODE = "true";
    for (const vercelEnv of ["preview", "development"]) {
      process.env.VERCEL_ENV = vercelEnv;
      for (const k of [SK_LIVE, RK_LIVE]) expect(() => assertStripeKeyAllowed(k), `${k.slice(0, 8)} ${vercelEnv}`).toThrow(/must use sk_test_/);
    }
  });

  it("a value that is not a secret key is still refused as a format error", async () => {
    const { assertStripeKeyAllowed } = await server();
    for (const k of ["pk_live_" + BODY, "whsec_" + BODY, "rk_" + BODY, ""]) expect(() => assertStripeKeyAllowed(k)).toThrow(/Invalid Stripe secret key format/);
  });

  it("inferStripeLivemode is true on a live key of either kind and false on a test key of either kind", async () => {
    const { inferStripeLivemode } = await server();
    for (const [k, live] of [[SK_LIVE, true], [RK_LIVE, true], [SK_TEST, false], [RK_TEST, false]] as const) {
      process.env.STRIPE_SECRET_KEY = k;
      expect(inferStripeLivemode(), k.slice(0, 8)).toBe(live);
    }
    delete process.env.STRIPE_SECRET_KEY;
    expect(inferStripeLivemode()).toBe(false);
  });

  it("isPlaceholderStripeKey reads the body after an rk_ prefix the same way as after sk_", async () => {
    const { isPlaceholderStripeKey } = await server();
    expect(isPlaceholderStripeKey("rk_test_dummy")).toBe(true);
    expect(isPlaceholderStripeKey("rk_test_dummy" + BODY)).toBe(true);
    expect(isPlaceholderStripeKey("rk_live_your_key_here" + BODY)).toBe(true);
    expect(isPlaceholderStripeKey(RK_TEST)).toBe(false);
    expect(isPlaceholderStripeKey(RK_LIVE)).toBe(false);
    expect(isPlaceholderStripeKey("sk_test_dummy" + BODY)).toBe(true);
  });
});
