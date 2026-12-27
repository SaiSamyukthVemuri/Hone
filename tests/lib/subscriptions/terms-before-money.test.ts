import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ENV_ON, fakeBilling, price, SOLO_PRICE } from "./helpers/fake-billing-client";
import { namingPolicy, savedPolicy } from "./helpers/saved-policy";

const h = vi.hoisted(() => ({ rpc: vi.fn(), billing: vi.fn(), saved: vi.fn(), names: vi.fn() }));
const user = { id: "00000000-0000-4000-8000-000000000001", email: "owner@example.test", email_confirmed_at: "2026-01-01" };
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error("redirect " + to); } }));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({ studio: { id: "studio-1" }, practitioner: { role: "owner" } }),
}));
vi.mock("@/lib/subscriptions/owner-billing", () => ({
  readOwnerBilling: async () => ({ billing: { plan: "solo", status: "canceled" }, error: null }),
  readOwnerProviderIds: async () => ({ customer: "cus_1", subscription: "sub_1", invoice: null }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user } }) },
    rpc: async () => ({ data: { status: "no_invitation" }, error: null }),
    from: () => { const q = { select: () => q, eq: () => q, limit: async () => ({ data: [], error: null }) }; return q; },
  }),
}));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ rpc: namingPolicy((name: string, args?: unknown) => h.rpc(name, args), () => h.names()), from: (table: string) => h.saved().from(table) }) }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://sandbox.example.test" }));
vi.mock("@/lib/subscriptions/billing-client", () => ({ createBillingStripeClient: h.billing }));
vi.mock("@/lib/legal/policy-dates", async (original) => {
  const real = await original<typeof import("@/lib/legal/policy-dates")>();
  const day = "2027-03-01", PRIVACY = "2027-03-02";
  return { ...real, POLICY_PUBLISHED_ON: day, PRIVACY_PUBLISHED_ON: PRIVACY, policyPublished: (at: Date, publishedOn = day) => real.policyPublished(at, publishedOn) };
});

import { restartSubscription } from "@/app/(app)/settings/subscription/actions";
import { beginAnotherStudioCheckout, beginStudioCheckout, beginStudioPlanCheckout } from "@/app/(auth)/no-access/checkout-action";
import { POLICY_ACCEPTED } from "@/lib/legal/policy-acceptance";
import { POLICY_PUBLISHED_ON, policyPublished, PRIVACY_PUBLISHED_ON } from "@/lib/legal/policy-dates";
import { chargeConsentValue } from "@/lib/subscriptions/charge-consent";
import { policyInForce } from "@/lib/subscriptions/policy-consent";

const TOKEN = "5f2b0c1e-8a5d-4c1b-9d3e-2a7f6b1c0d9e";
const STUDIO = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const checkoutUrl = "https://checkout.stripe.com/c/pay/one";
const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries({ plan: "solo", country: "US", charge_consent: chargeConsentValue("solo"), consent: POLICY_ACCEPTED, ...fields })) data.set(name, value);
  return data;
};
const PATHS: [string, (fields?: Record<string, string>) => Promise<unknown>, string][] = [
  ["first purchase", (f = {}) => beginStudioCheckout(form(f)), "/no-access?reason=checkout-terms&plan=solo"],
  ["another studio", (f = {}) => beginAnotherStudioCheckout(form({ confirm_another: "yes", request: TOKEN, ...f })), "/signup?plan=solo&reason=checkout-terms"],
  ["a plan for the studio the owner has", (f = {}) => beginStudioPlanCheckout(STUDIO, form({ request: TOKEN, ...f })), "/settings/subscription?reason=checkout-terms"],
  ["restart", (f = {}) => restartSubscription("studio-1", form(f)), "/settings/subscription?error=terms"],
];
const LIVE = { HONE_BILLING_STRIPE_SECRET_KEY: "rk_live_fixture" };
const midnight = Date.parse(PRIVACY_PUBLISHED_ON + "T05:00:00Z");
let stripe: ReturnType<typeof fakeBilling>;
const commands = () => h.rpc.mock.calls.map(([name]) => name as string);

function sellIn(live: boolean, at: number) {
  vi.useFakeTimers({ toFake: ["Date"], now: at });
  for (const [name, value] of Object.entries({ ...ENV_ON, ...(live ? LIVE : {}) })) vi.stubEnv(name, value);
  stripe = fakeBilling({ prices: { [SOLO_PRICE]: price({ livemode: live }) }, checkoutUrl });
  h.billing.mockReturnValue(stripe);
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  h.saved.mockReturnValue(savedPolicy());
  h.names.mockReturnValue({ terms: POLICY_PUBLISHED_ON, privacy: PRIVACY_PUBLISHED_ON });
  h.rpc.mockImplementation(async (name: string) => {
    const created = Math.floor(Date.now() / 1000);
    if (name === "claim_hone_restart") return { data: { id: "restart-1", created, attempt: "attempt-1", customer: "cus_1", plan: "solo" }, error: null };
    if (name.startsWith("claim_hone_checkout_generation")) return { data: 1, error: null };
    if (name.startsWith("claim_hone")) {
      const about = name === "claim_hone_signup" ? {} : name === "claim_hone_studio_plan" ? { intent: "existing", target: STUDIO, held: false, request: TOKEN } : { intent: "another", request: TOKEN, studio: null };
      return { data: { id: "00000000-0000-4000-8000-000000000009", state: "open", plan: "solo", country: "US", email: user.email, created, session: null, url: null, ...about }, error: null };
    }
    return { data: true, error: null };
  });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe.each(PATHS)("%s", (_name, buy, refusal) => {
  it("with a live key, the day before the Terms are published: refused before anything is claimed or Stripe is asked", async () => {
    sellIn(true, midnight - 1000);
    await expect(buy()).rejects.toThrow("redirect " + refusal);
    expect(h.rpc).not.toHaveBeenCalled();
    expect(stripe.calls.createCheckoutSession).toHaveLength(0);
  });

  it("with a live key, from the publish day on: the acceptance is saved, then Checkout opens", async () => {
    sellIn(true, midnight);
    await expect(buy()).rejects.toThrow("redirect " + checkoutUrl);
    expect(commands()).toContain("record_hone_checkout_consents");
    expect(stripe.calls.createCheckoutSession).toHaveLength(1);
  });

  it.each([
    ["an older version of both", () => savedPolicy({ terms: "2026-05-22", privacy: "2026-05-22" })],
    ["only the Terms", () => savedPolicy({ terms: POLICY_PUBLISHED_ON })],
    ["only the Privacy Policy", () => savedPolicy({ privacy: PRIVACY_PUBLISHED_ON })],
    ["the Privacy Policy under the day of the Terms", () => savedPolicy({ terms: POLICY_PUBLISHED_ON, privacy: POLICY_PUBLISHED_ON })],
  ])("the database saved %s: refused, and Stripe is not asked for a Checkout", async (_case, saved) => {
    sellIn(true, midnight);
    h.saved.mockReturnValue(saved());
    await expect(buy()).rejects.toThrow("redirect " + refusal);
    expect(stripe.calls.createCheckoutSession).toHaveLength(0);
  });

  it.each([
    ["the day of the Terms for both", { terms: POLICY_PUBLISHED_ON, privacy: POLICY_PUBLISHED_ON }],
    ["an older version of the Terms", { terms: "2026-05-22", privacy: PRIVACY_PUBLISHED_ON }],
  ])("the database would save %s: refused before anything is claimed", async (_case, days) => {
    sellIn(true, midnight);
    h.names.mockReturnValue(days);
    await expect(buy()).rejects.toThrow("redirect " + refusal);
    expect(h.rpc).not.toHaveBeenCalled();
    expect(stripe.calls.createCheckoutSession).toHaveLength(0);
  });

  it("a page opened before the new Privacy Policy names only the Terms day: asked again, and nothing is claimed", async () => {
    sellIn(true, midnight);
    await expect(buy({ consent: POLICY_PUBLISHED_ON })).rejects.toThrow(/redirect .*consent/);
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it("the box is not ticked: refused before anything is claimed", async () => {
    sellIn(true, midnight);
    await expect(buy({ consent: "" })).rejects.toThrow(/redirect .*consent/);
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it("with a test key the purchase can be rehearsed before the publish day", async () => {
    sellIn(false, midnight - 1000);
    await expect(buy()).rejects.toThrow("redirect " + checkoutUrl);
  });
});

it("the publish day starts at midnight in Toronto, and a date that is not a day never arrives", () => {
  expect(policyPublished(new Date("2027-03-01T04:59:59Z"), "2027-03-01")).toBe(false);
  expect(policyPublished(new Date("2027-03-01T05:00:00Z"), "2027-03-01")).toBe(true);
  for (const day of ["", "soon", "2027-13-01", "draft-2026-12-25"]) expect(policyPublished(new Date("2030-01-01"), day)).toBe(false);
  expect(policyInForce({ HONE_BILLING_STRIPE_SECRET_KEY: "pk_live_x" }, new Date("2030-01-01"))).toBe(false);
});
