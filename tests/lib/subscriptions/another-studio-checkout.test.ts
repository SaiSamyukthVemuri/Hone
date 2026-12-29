import { replayPair } from "../../helpers/replay";
import { POLICY_PUBLISHED_ON } from "@/lib/legal/policy-dates";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeBilling, price, SOLO_PRICE, STUDIO_PRICE, ENV_ON } from "./helpers/fake-billing-client";
import { savedPolicy } from "./helpers/saved-policy";

// Sam (6 Dec, #1878): an existing owner chooses explicitly between opening their studio, changing its plan, or creating
// ANOTHER studio. The third is intentional only: an explicit confirmation and a request token minted when the choice was
// shown, so a double submit, a retry or a return from Stripe reuses the same purchase instead of making a duplicate (0430's
// claim_hone_another_studio keys the attempt by that token). Sign in, then Stripe, then the studio details in onboarding.

const hooks = vi.hoisted(() => ({
  rpc: vi.fn(),
  consents: vi.fn(),
  user: vi.fn(),
  billing: vi.fn(),
  receptionistRows: vi.fn(),
  invitation: vi.fn(),
}));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error("redirect " + to); } }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: hooks.user },
    rpc: (fn: string) => (fn === "my_pending_invitation" ? hooks.invitation() : Promise.resolve({ data: null, error: { message: fn } })),
    from: () => {
      const q = { select: () => q, eq: () => q, limit: () => hooks.receptionistRows() };
      return q;
    },
  }),
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({ ...savedPolicy(), rpc: (fn: string, args: unknown) => (fn === "record_hone_checkout_consents" ? hooks.consents(args) : hooks.rpc(fn, args)) }),
}));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://sandbox.example.test" }));
vi.mock("@/lib/subscriptions/billing-client", () => ({ createBillingStripeClient: hooks.billing }));

import { beginAnotherStudioCheckout } from "@/app/(auth)/no-access/checkout-action";
import { chargeConsentValue } from "@/lib/subscriptions/charge-consent";

const user = {
  id: "00000000-0000-4000-8000-000000000001",
  email: "owner@example.test",
  email_confirmed_at: "2026-01-01",
  user_metadata: { full_name: "Avery Example" },
};
const TOKEN = "5f2b0c1e-8a5d-4c1b-9d3e-2a7f6b1c0d9e";
const checkoutUrl = "https://checkout.stripe.com/c/pay/another";
const attempt = (over: Record<string, unknown> = {}) => ({
  id: "00000000-0000-4000-8000-000000000009", state: "open", plan: "solo", country: "US", email: user.email, intent: "another",
  request: TOKEN, studio: null, created: Math.floor(Date.now() / 1000), session: null, url: null, ...over,
});
function submit(fields: Record<string, string> = {}) {
  const form = new FormData();
  const charge_consent = chargeConsentValue(fields.plan === "studio" ? "studio" : "solo");
  for (const [k, v] of Object.entries({ plan: "solo", confirm_another: "yes", request: TOKEN, charge_consent, consent: POLICY_PUBLISHED_ON, country: "US", ...fields })) form.set(k, v);
  return beginAnotherStudioCheckout(form);
}

beforeEach(() => {
  vi.resetAllMocks();
  for (const [key, value] of Object.entries(ENV_ON)) vi.stubEnv(key, value);
  hooks.consents.mockResolvedValue({ data: true, error: null });
  hooks.user.mockResolvedValue({ data: { user } });
  hooks.receptionistRows.mockResolvedValue({ data: [], error: null });
  hooks.invitation.mockResolvedValue({ data: { status: "no_invitation" }, error: null });
});

describe("create another studio: intentional only", () => {
  it.each([
    ["no confirmation", { confirm_another: "" }],
    ["no request token", { request: "" }],
    ["a malformed request token", { request: "not-a-uuid" }],
  ])("%s: nothing is claimed and Stripe is never called", async (_label, fields) => {
    const stripe = fakeBilling();
    hooks.billing.mockReturnValue(stripe);
    await expect(submit(fields)).rejects.toThrow("redirect /signup?plan=solo&reason=another-confirm");
    expect(hooks.rpc).not.toHaveBeenCalled();
    expect(stripe.calls.createCheckoutSession).toHaveLength(0);
  });

  // Codex P2 4817689370: the additional studio's owner membership carries a fresh acceptance of the current policies.
  it.each([["no acceptance", { consent: "" }], ["a value the box never sends", { consent: "yes" }]])(
    "%s: nothing is claimed and Stripe is never called",
    async (_label, fields) => {
      const stripe = fakeBilling();
      hooks.billing.mockReturnValue(stripe);
      await expect(submit(fields)).rejects.toThrow("redirect /signup?plan=solo&reason=checkout-consent");
      expect(hooks.rpc).not.toHaveBeenCalled();
      expect(stripe.calls.createCheckoutSession).toHaveLength(0);
    },
  );

  it.each([["no charge box", { charge_consent: "" }], ["the box of the other plan", { charge_consent: chargeConsentValue("studio") }]])(
    "%s: nothing is claimed and Stripe is never called",
    async (_label, fields) => {
      const stripe = fakeBilling();
      hooks.billing.mockReturnValue(stripe);
      await expect(submit(fields)).rejects.toThrow("redirect /signup?plan=solo&reason=checkout-charge");
      expect(hooks.rpc).not.toHaveBeenCalled();
      expect(stripe.calls.createCheckoutSession).toHaveLength(0);
    },
  );

  it("a receptionist is never sent into payment", async () => {
    hooks.receptionistRows.mockResolvedValue({ data: [{ id: "r1" }], error: null });
    await expect(submit()).rejects.toThrow("redirect /no-access");
    expect(hooks.rpc).not.toHaveBeenCalled();
  });

  it("claims by the request token, opens ONE Checkout that returns to the signup choice, and binds it", async () => {
    const stripe = fakeBilling({ prices: { [STUDIO_PRICE]: price({ id: STUDIO_PRICE, unit_amount: 9900 }) }, checkoutUrl });
    hooks.billing.mockReturnValue(stripe);
    hooks.rpc
      .mockResolvedValueOnce({ data: attempt({ plan: "studio" }) })
      .mockResolvedValueOnce({ data: 1 })
      .mockResolvedValueOnce({ data: true });
    await expect(submit({ plan: "studio" })).rejects.toThrow("redirect " + checkoutUrl);
    expect(hooks.rpc.mock.calls.map((c) => c[0])).toEqual(["claim_hone_another_studio", "claim_hone_checkout_generation", "bind_hone_checkout"]);
    expect(hooks.consents.mock.calls).toEqual([[expect.objectContaining({
      p_attempt: attempt().id, p_user: user.id, p_restart: null, p_plan: "studio", p_price_minor: 9900, p_price_currency: "usd" })]]);
    expect(hooks.rpc.mock.calls[0][1]).toEqual({
      p_user: user.id, p_plan: "studio", p_request: TOKEN, p_studio: "Avery Example's new studio", p_owner: "Avery Example", p_country: "US",
    });
    expect(stripe.calls.createCheckoutSession).toHaveLength(1);
    expect(stripe.calls.createCheckoutSession[0]).toMatchObject({
      metadata: { hone_plan: "studio", hone_attempt_id: attempt().id, hone_user_id: user.id },
      successUrl: "https://sandbox.example.test/signup?plan=studio&reason=confirming-payment",
      cancelUrl: "https://sandbox.example.test/signup?plan=studio",
    });
  });

  const openCheckout = () => fakeBilling({ prior: { id: "cs_test", status: "open", url: checkoutUrl, expires_at: Math.floor(Date.now() / 1000) + 20 * 60 } });

  it("a retry or a return reuses the bound Checkout: no second purchase", async () => {
    const stripe = openCheckout();
    hooks.billing.mockReturnValue(stripe);
    hooks.rpc.mockResolvedValue({ data: attempt({ session: "cs_test", url: checkoutUrl }) });
    await expect(submit()).rejects.toThrow("redirect " + checkoutUrl);
    await expect(submit()).rejects.toThrow("redirect " + checkoutUrl);
    expect(stripe.calls.createCheckoutSession).toHaveLength(0);
  });

  describe("an ordinary purchase that is already open", () => {
    const first = (over: Record<string, unknown> = {}) => attempt({ intent: "first", request: null, session: "cs_test", url: checkoutUrl, ...over });
    const changed = () => hooks.rpc.mock.calls.filter(([fn]) => fn === "use_hone_checkout_for_another_studio");
    const answer = (a: Record<string, unknown>, change: unknown = { data: true, error: null }) =>
      hooks.rpc.mockImplementation(async (fn: string) => (fn === "claim_hone_another_studio" ? { data: a } : fn === "use_hone_checkout_for_another_studio" ? change : { data: 1 }));

    it("pays for the other studio from the moment the owner is sent to it", async () => {
      hooks.billing.mockReturnValue(openCheckout());
      answer(first());
      await expect(submit()).rejects.toThrow("redirect " + checkoutUrl);
      expect(changed()).toEqual([["use_hone_checkout_for_another_studio", { p_attempt: attempt().id, p_user: user.id, p_request: TOKEN }]]);
    });

    it.each([
      ["another plan", () => openCheckout(), first({ plan: "studio" }), "checkout-open"],
      ["another country", () => openCheckout(), first({ country: "CA" }), "checkout-open"],
      ["a finished payment", () => fakeBilling({ prior: { id: "cs_test", status: "complete", url: null, expires_at: 0 } }), first(), "confirming-payment"],
    ])("%s: the owner is not sent to pay, and the purchase stays what it was", async (_label, stripe, a, reason) => {
      hooks.billing.mockReturnValue(stripe());
      answer(a);
      await expect(submit()).rejects.toThrow("redirect /signup?plan=solo&reason=" + reason);
      expect(changed()).toEqual([]);
    });

    it.each([["refuses", { data: false, error: null }], ["fails", { data: null, error: { message: "down" } }]])(
      "when the change %s, the owner is not sent to pay for the wrong studio", async (_label, change) => {
        hooks.billing.mockReturnValue(openCheckout());
        answer(first(), change);
        await expect(submit()).rejects.toThrow("redirect /signup?plan=solo&reason=checkout-unavailable");
      });
  });

  it("a paid purchase is never paid again; the owner waits for the new studio on the signup choice", async () => {
    hooks.billing.mockReturnValue(fakeBilling());
    hooks.rpc.mockResolvedValue({ data: attempt({ state: "paid" }) });
    await expect(submit()).rejects.toThrow("redirect /signup?plan=solo&reason=confirming-payment");
  });

  it("another plan's open Checkout, an ineligible account, or a store failure each stay on the signup choice", async () => {
    hooks.billing.mockReturnValue(openCheckout());
    hooks.rpc.mockResolvedValue({ data: attempt({ plan: "studio", session: "cs_test", url: checkoutUrl }) });
    await expect(submit()).rejects.toThrow("redirect /signup?plan=solo&reason=checkout-open");
    hooks.rpc.mockResolvedValue({ data: { state: "ineligible" } });
    await expect(submit()).rejects.toThrow("redirect /signup?plan=solo&reason=another-ineligible");
    hooks.rpc.mockResolvedValue({ data: null, error: { message: "down" } });
    await expect(submit()).rejects.toThrow("redirect /signup?plan=solo&reason=checkout-unavailable");
  });

  it("the first-studio Checkout still returns to its own pages", async () => {
    const stripe = fakeBilling({ prices: { [SOLO_PRICE]: price({ id: SOLO_PRICE, unit_amount: 4900 }) }, checkoutUrl });
    hooks.billing.mockReturnValue(stripe);
    hooks.rpc
      .mockResolvedValueOnce({ data: { ...attempt(), intent: "first", request: null } })
      .mockResolvedValueOnce({ data: 1 })
      .mockResolvedValueOnce({ data: true });
    const { beginStudioCheckout } = await import("@/app/(auth)/no-access/checkout-action");
    const form = new FormData();
    form.set("plan", "solo");
    form.set("charge_consent", chargeConsentValue("solo"));
    form.set("consent", POLICY_PUBLISHED_ON);
    form.set("country", "US");
    await expect(beginStudioCheckout(form)).rejects.toThrow("redirect " + checkoutUrl);
    expect(hooks.rpc.mock.calls[0][0]).toBe("claim_hone_signup");
    expect(stripe.calls.createCheckoutSession[0]).toMatchObject({
      successUrl: "https://sandbox.example.test/no-access?reason=confirming-payment",
      cancelUrl: "https://sandbox.example.test/no-access?plan=solo&country=US",
    });
  });
});

it.each(["first", "another"] as const)("[seed 6351] paired %s studio launches bind one Checkout", async intent => {
  const { beginStudioCheckout } = await import("@/app/(auth)/no-access/checkout-action");
  const stripe = fakeBilling({ prices: { [SOLO_PRICE]: price({ id: SOLO_PRICE, unit_amount: 4900 }) }, checkoutUrl });
  hooks.billing.mockReturnValue(stripe);
  const claim = intent === "first" ? "claim_hone_signup" : "claim_hone_another_studio";
  const active = attempt({ intent, request: intent === "first" ? null : TOKEN });
  let leases = 0;
  hooks.rpc.mockImplementation(async (name: string) => {
    if (name === claim) return { data: active };
    if (name === "claim_hone_checkout_generation") return { data: ++leases === 1 ? 1 : null };
    if (name === "bind_hone_checkout") return { data: true };
    throw new Error("Unexpected command");
  });
  const result = await replayPair(async () => {
    const data = new FormData();
    for (const [k, v] of Object.entries({ plan: "solo", charge_consent: chargeConsentValue("solo"), consent: POLICY_PUBLISHED_ON, country: "US" })) data.set(k, v);
    return (intent === "first" ? beginStudioCheckout(data) : submit()).catch((error: Error) => error.message);
  });
  expect(result).toContain("redirect " + checkoutUrl);
  expect(result).toContainEqual(expect.stringContaining("confirming-payment"));
  expect(stripe.calls.createCheckoutSession).toMatchObject([{ attemptId: active.id, generation: 1 }]);
  expect(hooks.rpc.mock.calls.filter(([name]) => name === "bind_hone_checkout")).toHaveLength(1);
});
