import { replayPair } from "../../helpers/replay";
import { POLICY_PUBLISHED_ON } from "@/lib/legal/policy-dates";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ENV_ON, fakeBilling, price, SOLO_PRICE, STUDIO_PRICE } from "./helpers/fake-billing-client";
import { savedPolicy } from "./helpers/saved-policy";

// An owner without a subscription chooses a plan for the studio they have. The database decides (0601, proved in
// tests/db/existing-studio-plan-0601.db.test.ts). Here: what the app sends, and that no other open Checkout is shown as this one.
const hooks = vi.hoisted(() => ({ rpc: vi.fn(), consents: vi.fn(), user: vi.fn(), billing: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error("redirect " + to); } }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: hooks.user },
    rpc: async () => ({ data: { status: "no_invitation" }, error: null }),
    from: () => { const q = { select: () => q, eq: () => q, limit: async () => ({ data: [], error: null }) }; return q; },
  }),
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({ ...savedPolicy(), rpc: (fn: string, args: unknown) => (fn === "record_hone_checkout_consents" ? hooks.consents(args) : hooks.rpc(fn, args)) }),
}));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://sandbox.example.test" }));
vi.mock("@/lib/subscriptions/billing-client", () => ({ createBillingStripeClient: hooks.billing }));

import { beginAnotherStudioCheckout, beginStudioPlanCheckout } from "@/app/(auth)/no-access/checkout-action";
import { chargeConsentValue } from "@/lib/subscriptions/charge-consent";

const STUDIO = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const TOKEN = "5f2b0c1e-8a5d-4c1b-9d3e-2a7f6b1c0d9e";
const user = { id: "00000000-0000-4000-8000-000000000001", email: "owner@example.test", email_confirmed_at: "2026-01-01", user_metadata: { full_name: "Avery Example" } };
const url = "https://checkout.stripe.com/c/pay/plan";
const attempt = (over: Record<string, unknown> = {}) => ({
  id: "00000000-0000-4000-8000-000000000009", state: "open", plan: "studio", country: "CA", email: user.email, intent: "existing", target: STUDIO,
  held: false, request: TOKEN, created: Math.floor(Date.now() / 1000), session: null, url: null, ...over,
});
function form(fields: Record<string, string> = {}) {
  const data = new FormData();
  for (const [k, v] of Object.entries({ plan: "studio", request: TOKEN, charge_consent: chargeConsentValue("studio"), consent: POLICY_PUBLISHED_ON, ...fields })) data.set(k, v);
  return data;
}
const choose = (fields?: Record<string, string>, studio = STUDIO) => beginStudioPlanCheckout(studio, form(fields));
const back = "redirect /settings/subscription?reason=";
let stripe: ReturnType<typeof fakeBilling>;

beforeEach(() => {
  vi.resetAllMocks();
  for (const [key, value] of Object.entries(ENV_ON)) vi.stubEnv(key, value);
  hooks.consents.mockResolvedValue({ data: true, error: null });
  hooks.user.mockResolvedValue({ data: { user } });
  stripe = fakeBilling({ prices: { [SOLO_PRICE]: price(), [STUDIO_PRICE]: price({ id: STUDIO_PRICE, unit_amount: 9900 }) }, checkoutUrl: url });
  hooks.billing.mockReturnValue(stripe);
});

describe("a plan for the studio the owner has", () => {
  it("names the studio, asks no country when none was given, saves the consent, and comes back to Settings", async () => {
    hooks.rpc.mockResolvedValueOnce({ data: attempt() }).mockResolvedValueOnce({ data: 1 }).mockResolvedValueOnce({ data: true });
    await expect(choose()).rejects.toThrow("redirect " + url);
    expect(hooks.rpc.mock.calls[0]).toEqual(["claim_hone_studio_plan",
      { p_user: user.id, p_studio: STUDIO, p_plan: "studio", p_request: TOKEN, p_owner: "Avery Example", p_country: null }]);
    expect(hooks.consents).toHaveBeenCalledWith(expect.objectContaining({ p_attempt: attempt().id, p_plan: "studio", p_price_minor: 9900 }));
    expect(stripe.calls.createCheckoutSession).toHaveLength(1);
    expect(stripe.calls.createCheckoutSession[0]).toMatchObject({
      successUrl: "https://sandbox.example.test/settings/subscription?reason=confirming-payment",
      cancelUrl: "https://sandbox.example.test/settings/subscription?plan=studio",
      metadata: { hone_attempt_id: attempt().id, hone_payment_country: "CA" },
    });
  });

  it.each([
    ["already_paid", "already-paid"], ["seat_limit", "team-too-big"], ["studio_currency", "studio-currency"], ["other_owner_paying", "other-owner"],
    ["country_required", "checkout-country"], ["ineligible", "another-ineligible"],
  ])("%s: says so, and Stripe is never asked", async (state, reason) => {
    hooks.rpc.mockResolvedValueOnce({ data: { state } });
    await expect(choose()).rejects.toThrow(back + reason);
    expect(stripe.calls.createCheckoutSession).toHaveLength(0);
    expect(hooks.consents).not.toHaveBeenCalled();
  });

  it.each([
    ["a purchase of a first studio", { intent: "first", target: null }], ["another studio of this owner", { target: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" }],
  ])("an open Checkout for %s is never opened from here, also when it is old", async (_what, over) => {
    const now = Math.floor(Date.now() / 1000), old = now - 32 * 60;
    const other = (created: number) => { stripe = fakeBilling({ prior: { id: "cs_other", status: "open", url: "https://checkout.stripe.com/c/pay/other", expires_at: created + 3600 } }); hooks.billing.mockReturnValue(stripe); };
    other(now);
    hooks.rpc.mockResolvedValueOnce({ data: attempt({ ...over, session: "cs_other", url: "https://checkout.stripe.com/c/pay/other" }) });
    await expect(choose()).rejects.toThrow(back + "checkout-open");
    expect(hooks.consents).not.toHaveBeenCalled();
    other(old);
    hooks.rpc.mockResolvedValueOnce({ data: attempt({ ...over, session: "cs_other", created: old }) });
    await expect(choose()).rejects.toThrow(back + "checkout-open");
    expect(stripe.calls.createCheckoutSession).toHaveLength(0);
  });

  it("a payment that waits for Hone, or one that is done, is shown as being confirmed, never paid again", async () => {
    for (const over of [{ held: true }, { state: "paid" }]) {
      hooks.rpc.mockResolvedValueOnce({ data: attempt(over) });
      await expect(choose()).rejects.toThrow(back + "confirming-payment");
    }
    hooks.rpc.mockResolvedValueOnce({ data: attempt({ state: "expired" }) });
    await expect(choose()).rejects.toThrow(back + "checkout-expired");
    expect(stripe.calls.createCheckoutSession).toHaveLength(0);
  });

  it("without the consent, the plan or a real studio id nothing is claimed", async () => {
    await expect(choose({ charge_consent: chargeConsentValue("solo") })).rejects.toThrow(back + "checkout-charge");
    await expect(choose({ consent: "" })).rejects.toThrow(back + "checkout-consent");
    await expect(choose({ plan: "team" })).rejects.toThrow(back + "checkout-input");
    await expect(choose({}, "../x")).rejects.toThrow(back + "checkout-unavailable");
    expect(hooks.rpc).not.toHaveBeenCalled();
  });

  it("where plans are closed for this owner nothing is claimed", async () => {
    vi.stubEnv("HONE_SELF_SERVE_CHECKOUT_ENABLED", "false");
    vi.stubEnv("HONE_BILLING_RUNTIME_ENABLED", "true");
    await expect(choose()).rejects.toThrow("redirect /no-access");
    expect(hooks.rpc).not.toHaveBeenCalled();
  });

  it("and the other way round: another studio never opens the Checkout of this plan", async () => {
    hooks.rpc.mockResolvedValueOnce({ data: attempt({ country: "US", url }) });
    await expect(beginAnotherStudioCheckout(form({ confirm_another: "yes", country: "US" }))).rejects.toThrow("redirect /signup?plan=studio&reason=checkout-open");
  });
});

it("[seed 6352] both studio plan tabs target one checkout generation", async () => {
  const active = attempt();
  let leases = 0;
  hooks.rpc.mockImplementation(async (name: string) => {
    if (name === "claim_hone_studio_plan") return { data: active };
    if (name === "claim_hone_checkout_generation") return { data: ++leases === 1 ? 1 : null };
    if (name === "bind_hone_checkout") return { data: true };
    throw new Error("Unexpected command");
  });
  const result = await replayPair(() => choose().catch((error: Error) => error.message));
  expect(result).toContain("redirect " + url);
  expect(result).toContainEqual(expect.stringContaining("confirming-payment"));
  expect(stripe.calls.createCheckoutSession).toMatchObject([{ attemptId: active.id, generation: 1 }]);
  expect(hooks.rpc.mock.calls.filter(([name]) => name === "bind_hone_checkout")).toHaveLength(1);
});
