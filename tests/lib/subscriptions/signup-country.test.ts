// HON-89 (Sam, 7 Dec): paid signup asks "Canada or United States", with no default. The answer is required before any
// purchase is claimed or Stripe is called, travels to the claim (which stores it on the purchase, 0444) and to the Checkout
// metadata, and an open purchase for another country is never reused. The DB half: tests/db/paid-signup-country-0444.db.test.ts.
import { POLICY_ACCEPTED } from "@/lib/legal/policy-acceptance";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { beginAnotherStudioCheckout, beginStudioCheckout } from "@/app/(auth)/no-access/checkout-action";
import { parseStudioCountry } from "@/lib/billing/signup-country";
import { chargeConsentValue } from "@/lib/subscriptions/charge-consent";
import { fakeBilling, price, SOLO_PRICE, ENV_ON } from "./helpers/fake-billing-client";
import { namingPolicy, savedPolicy } from "./helpers/saved-policy";

const hooks = vi.hoisted(() => ({ rpc: vi.fn(), user: vi.fn(), billing: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error("redirect " + to);
  },
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: hooks.user },
    rpc: () => Promise.resolve({ data: { status: "no_invitation" }, error: null }),
    from: () => {
      const q = { select: () => q, eq: () => q, limit: () => Promise.resolve({ data: [], error: null }) };
      return q;
    },
  }),
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    ...savedPolicy(),
    rpc: namingPolicy((fn: string, args: unknown) => (fn === "record_hone_checkout_consents" ? { data: true, error: null } : hooks.rpc(fn, args))),
  }),
}));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://sandbox.example.test" }));
vi.mock("@/lib/subscriptions/billing-client", () => ({ createBillingStripeClient: hooks.billing }));

const user = { id: "00000000-0000-4000-8000-000000000001", email: "owner@example.test", email_confirmed_at: "2026-01-01" };
const TOKEN = "00000000-0000-4000-8000-0000000000aa";
const checkoutUrl = "https://checkout.stripe.com/c/pay/test";
const attempt = (country: string) => ({
  id: "00000000-0000-4000-8000-000000000002", plan: "solo", country, state: "open",
  created: Math.floor(Date.now() / 1000), email: user.email, session: null, url: null,
});

type Path = "first" | "another";
function submit(path: Path, country: string | null) {
  const form = new FormData();
  form.set("plan", "solo");
  form.set("charge_consent", chargeConsentValue("solo"));
  form.set("consent", POLICY_ACCEPTED);
  if (country !== null) form.set("country", country);
  if (path === "another") {
    form.set("confirm_another", "yes");
    form.set("request", TOKEN);
    return beginAnotherStudioCheckout(form);
  }
  return beginStudioCheckout(form);
}
const at = (path: Path, reason: string) =>
  path === "first" ? `redirect /no-access?reason=${reason}&plan=solo` : `redirect /signup?plan=solo&reason=${reason}`;
const claimName = (path: Path) => (path === "first" ? "claim_hone_signup" : "claim_hone_another_studio");

let stripe: ReturnType<typeof fakeBilling>;
beforeEach(() => {
  vi.resetAllMocks();
  for (const [key, value] of Object.entries(ENV_ON)) vi.stubEnv(key, value);
  hooks.user.mockResolvedValue({ data: { user } });
  stripe = fakeBilling({ prices: { [SOLO_PRICE]: price({ id: SOLO_PRICE, unit_amount: 4900 }) }, checkoutUrl });
  hooks.billing.mockReturnValue(stripe);
});
afterEach(() => vi.unstubAllEnvs());

it("accepts exactly CA and US; nothing else is read as a country", () => {
  expect(parseStudioCountry("CA")).toBe("CA");
  expect(parseStudioCountry("US")).toBe("US");
  for (const v of [null, "", "ca", "us", "CAN", "USA", "GB", "MX"]) expect(parseStudioCountry(v)).toBeNull();
});

describe.each(["first", "another"] as const)("%s purchase", (path) => {
  it.each([["no answer", null], ["an empty answer", ""], ["an unsupported country", "GB"], ["a lower-case code", "ca"]])(
    "refuses %s before any purchase is claimed or Stripe is called",
    async (_label, country) => {
      await expect(submit(path, country)).rejects.toThrow(at(path, "checkout-country"));
      expect(hooks.rpc).not.toHaveBeenCalled();
      expect(stripe.calls.createCheckoutSession).toHaveLength(0);
    },
  );

  it.each(["CA", "US"])("sends %s to the claim and to the Checkout metadata", async (country) => {
    hooks.rpc.mockResolvedValueOnce({ data: attempt(country) }).mockResolvedValueOnce({ data: 1 }).mockResolvedValueOnce({ data: true });
    await expect(submit(path, country)).rejects.toThrow("redirect " + checkoutUrl);
    expect(hooks.rpc.mock.calls[0][0]).toBe(claimName(path));
    expect(hooks.rpc.mock.calls[0][1]).toMatchObject({ p_country: country });
    expect(stripe.calls.createCheckoutSession).toHaveLength(1);
    expect(stripe.calls.createCheckoutSession[0].metadata).toMatchObject({ hone_payment_country: country });
  });

  // The guard that keeps the signup flag from working before 0444 is applied: the claim takes p_country, which only 0444
  // defines. Without it PostgREST refuses the call, and the owner is told checkout is unavailable before Stripe is touched.
  it("opens no Checkout when the database refuses the country-taking claim (0444 not applied)", async () => {
    hooks.rpc.mockResolvedValue({ data: null, error: { code: "PGRST202", message: "Could not find the function" } });
    await expect(submit(path, "CA")).rejects.toThrow(at(path, "checkout-unavailable"));
    expect(hooks.rpc.mock.calls.map((c) => c[0])).toEqual([claimName(path)]);
    expect(stripe.calls.createCheckoutSession).toHaveLength(0);
  });

  it("the database's own refusal of a missing country is shown as the country question", async () => {
    hooks.rpc.mockResolvedValueOnce({ data: { state: "country_required" } });
    await expect(submit(path, "US")).rejects.toThrow(at(path, "checkout-country"));
    expect(stripe.calls.createCheckoutSession).toHaveLength(0);
  });

  it("never reuses an open purchase recorded for the other country", async () => {
    hooks.rpc.mockResolvedValueOnce({ data: attempt("US") });
    await expect(submit(path, "CA")).rejects.toThrow(at(path, "checkout-open"));
    expect(hooks.rpc.mock.calls.map((c) => c[0])).toEqual([claimName(path)]);
    expect(stripe.calls.createCheckoutSession).toHaveLength(0);
  });

  it("never hands back an open Stripe session whose metadata names the other country", async () => {
    const other = fakeBilling({
      prices: { [SOLO_PRICE]: price({ id: SOLO_PRICE, unit_amount: 4900 }) },
      checkoutUrl,
      prior: {
        id: "cs_prior", status: "open", url: "https://checkout.stripe.com/c/pay/prior",
        expires_at: Math.floor(Date.now() / 1000) + 600, metadata: { hone_plan: "solo", hone_payment_country: "US" },
      } as never,
    });
    hooks.billing.mockReturnValue(other);
    hooks.rpc.mockResolvedValueOnce({ data: attempt("CA") }).mockResolvedValueOnce({ data: 1 }).mockResolvedValue({ data: true });
    await expect(submit(path, "CA")).rejects.toThrow(at(path, "checkout-open"));
    expect(other.calls.createCheckoutSession).toHaveLength(0);
  });
});
