import { POLICY_PUBLISHED_ON } from "@/lib/legal/policy-dates";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { restartSubscription } from "@/app/(app)/settings/subscription/actions";
import { chargeConsentValue } from "@/lib/subscriptions/charge-consent";
import { ENV_ON, fakeBilling, price, STUDIO_PRICE } from "./helpers/fake-billing-client";
import { savedPolicy } from "./helpers/saved-policy";

// Codex P2 (settings/subscription/actions.ts:134, raised on #1820 against code it carries from #1878): a restart retry
// more than a minute after the intent was claimed reused the claim time as "now", so the session's expiry fell under
// Stripe's 30-minute minimum. The retry must never send such an expiry, and must keep ONE live checkout per restart.
const h = vi.hoisted(() => ({ offer: vi.fn(), again: vi.fn(), admin: vi.fn(), consents: vi.fn(), billing: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error("redirect " + to);
  },
}));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({ studio: { id: "studio-1" }, practitioner: { role: "owner" } }),
}));
vi.mock("@/lib/subscriptions/owner-billing", () => ({
  readOwnerBilling: async () => ({ billing: { plan: "studio", status: "canceled", canceled_at: "2026-12-20T00:00:00Z" }, error: null }),
  readOwnerProviderIds: async () => ({ customer: "cus_1", subscription: "sub_1", invoice: null }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: "owner-1", email: "owner@example.test" } } }) } }),
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({ ...savedPolicy(), rpc: (fn: string, args: unknown) => (fn === "record_hone_checkout_consents" ? h.consents(args) : h.admin(fn, args)) }),
}));
vi.mock("@/lib/subscriptions/studio-offer", () => ({ readStudioOffer: h.offer, readStudioOfferStrictly: h.again }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://sandbox.example.test" }));
vi.mock("@/lib/subscriptions/billing-client", () => ({ createBillingStripeClient: h.billing }));

const agreed = { charge_consent: chargeConsentValue("studio"), consent: POLICY_PUBLISHED_ON };
function restart(fields: Record<string, string> = agreed) {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  return restartSubscription("studio-1", form);
}
const nowS = () => Math.floor(Date.now() / 1000);
const intent = (id: string, ageSeconds: number) => ({ id, created: nowS() - ageSeconds, attempt: "attempt-1", customer: "cus_1", plan: "studio" });
const checkoutUrl = "https://checkout.stripe.test/c/cs_test_1";
type Prior = { id: string; status: string; url: string | null; expires_at: number } | null;
function stripe(prior: Prior = null) {
  const s = fakeBilling({ prices: { [STUDIO_PRICE]: price({ id: STUDIO_PRICE, unit_amount: 9900 }) }, checkoutUrl, prior });
  h.billing.mockReturnValue(s);
  return s;
}
/** The database: the first claim returns `first`; a claim naming it as expired replaces it with `next` (or keeps it). */
function database(first: ReturnType<typeof intent>, next: ReturnType<typeof intent> | null = null) {
  h.admin.mockImplementation(async (fn: string, args: { p_expired: string | null }) => {
    if (fn !== "claim_hone_restart") return { data: null };
    return { data: args.p_expired === first.id && next ? next : first };
  });
}
const claims = () => h.admin.mock.calls.filter((c) => c[0] === "claim_hone_restart").map((c) => c[1].p_expired);

beforeEach(() => {
  vi.resetAllMocks();
  for (const [key, value] of Object.entries(ENV_ON)) vi.stubEnv(key, value);
  h.consents.mockResolvedValue({ data: true, error: null });
  h.offer.mockResolvedValue(null);
  h.again.mockImplementation(() => h.offer());
});
afterEach(() => vi.unstubAllEnvs());

it("a retry five minutes after a claim that never reached Stripe opens ONE session at least 30 minutes from the retry", async () => {
  const s = stripe(null);
  const old = intent("restart-old", 5 * 60);
  const fresh = intent("restart-new", 0);
  database(old, fresh);
  await expect(restart()).rejects.toThrow("redirect " + checkoutUrl);
  expect(s.calls.createCheckoutSession).toHaveLength(1);
  const [made] = s.calls.createCheckoutSession;
  expect(made.expiresAt).toBeGreaterThanOrEqual(nowS() + 30 * 60);
  // A fresh intent keys the request, so it can never collide with anything the old intent may have sent.
  expect(made.attemptId).toBe("restart-new");
  expect(made.metadata).toMatchObject({ hone_restart_id: "restart-new" });
  expect(claims()).toEqual([null, "restart-old"]);
});

it("never sends Stripe an expiry under 30 minutes from now, whatever the intent's age", async () => {
  for (const age of [0, 30, 60, 61, 90, 119, 120, 300, 29 * 60, 31 * 60, 3600]) {
    vi.resetAllMocks();
    for (const [key, value] of Object.entries(ENV_ON)) vi.stubEnv(key, value);
    h.consents.mockResolvedValue({ data: true, error: null });
    const s = stripe(null);
    database(intent("restart-old", age), intent("restart-new", 0));
    await restart().catch(() => undefined);
    for (const made of s.calls.createCheckoutSession) expect(made.expiresAt, `age ${age}s`).toBeGreaterThanOrEqual(nowS() + 30 * 60);
  }
});

it("a retry within a minute of the claim reuses the claim's stable Stripe key (a lost response returns the same session)", async () => {
  const s = stripe(null);
  const fresh = intent("restart-1", 20);
  database(fresh);
  await expect(restart()).rejects.toThrow("redirect " + checkoutUrl);
  expect(s.calls.createCheckoutSession).toHaveLength(1);
  expect(s.calls.createCheckoutSession[0].expiresAt).toBe(fresh.created + 31 * 60);
  expect(claims()).toEqual([null]);
});

it("between one and two minutes after the claim, with no session found yet, it waits instead of opening a second one", async () => {
  const s = stripe(null);
  database(intent("restart-1", 90), intent("restart-new", 0));
  await expect(restart()).rejects.toThrow("error=restart");
  expect(s.calls.createCheckoutSession).toHaveLength(0);
  expect(claims()).toEqual([null]);
});

it("reuses the intent's open session, and waits on one that is about to expire, never opening a second", async () => {
  const s = stripe({ id: "cs_prior", status: "open", url: checkoutUrl, expires_at: nowS() + 20 * 60 });
  database(intent("restart-1", 5 * 60), intent("restart-new", 0));
  await expect(restart()).rejects.toThrow("redirect " + checkoutUrl);
  const s2 = stripe({ id: "cs_prior", status: "open", url: checkoutUrl, expires_at: nowS() + 30 });
  await expect(restart()).rejects.toThrow("error=restart");
  expect(s.calls.createCheckoutSession).toHaveLength(0);
  expect(s2.calls.createCheckoutSession).toHaveLength(0);
  expect(claims()).toEqual([null, null]);
});

it("fails closed when the lookup for the intent's session fails", async () => {
  const s = stripe(null);
  Object.assign(s, { findAttemptSession: vi.fn().mockRejectedValue(new Error("stripe lookup timed out")) });
  database(intent("restart-1", 5 * 60), intent("restart-new", 0));
  await expect(restart()).rejects.toThrow("error=restart");
  expect(s.calls.createCheckoutSession).toHaveLength(0);
  expect(claims()).toEqual([null]);
});

it("sends a paid restart to the restarting notice", async () => {
  const s = stripe({ id: "cs_prior", status: "complete", url: null, expires_at: nowS() - 60 });
  database(intent("restart-1", 40 * 60), intent("restart-new", 0));
  await expect(restart()).rejects.toThrow("notice=restarting");
  expect(s.calls.createCheckoutSession).toHaveLength(0);
});

it("a restart that was refunded and canceled in Stripe can be started again, and opens one Checkout for a new restart", async () => {
  const s = stripe({ id: "cs_prior", status: "complete", url: null, expires_at: nowS() - 60, purchaseEnded: true } as never);
  database(intent("restart-1", 40 * 60), intent("restart-new", 0));
  await expect(restart()).rejects.toThrow("redirect " + checkoutUrl);
  expect(s.calls.createCheckoutSession.map((made) => made.attemptId)).toEqual(["restart-new"]);
  expect(claims()).toEqual([null, "restart-1"]);
});

it("with no webhook signing secret, claims no restart and reopens no existing checkout", async () => {
  vi.stubEnv("HONE_BILLING_WEBHOOK_SECRET", "");
  stripe({ id: "cs_prior", status: "open", url: checkoutUrl, expires_at: nowS() + 20 * 60 });
  database(intent("restart-1", 5 * 60), intent("restart-new", 0));
  await expect(restart()).rejects.toThrow("error=restart");
  expect(claims()).toEqual([]);
});

// A restart starts a new monthly charge, so it asks for the same two boxes as a first purchase.
it.each([
  ["no charge box", { consent: POLICY_PUBLISHED_ON }, "error=charge"],
  ["the charge box of the other plan", { ...agreed, charge_consent: chargeConsentValue("solo") }, "error=charge"],
  ["no Terms box", { charge_consent: agreed.charge_consent }, "error=consent"],
])("restarts nothing with %s", async (_label, fields, answer) => {
  const s = stripe({ id: "cs_prior", status: "open", url: checkoutUrl, expires_at: nowS() + 20 * 60 });
  database(intent("restart-1", 0));
  await expect(restart(fields)).rejects.toThrow(answer);
  expect(claims()).toEqual([]);
  expect(h.consents).not.toHaveBeenCalled();
  expect(s.calls.createCheckoutSession).toHaveLength(0);
});

it("saves the consent for the restart the owner is sent to, before Stripe is asked", async () => {
  const s = stripe(null);
  database(intent("restart-old", 5 * 60), intent("restart-new", 0));
  h.consents.mockImplementation(async () => {
    expect(s.calls.createCheckoutSession).toHaveLength(0);
    return { data: true, error: null };
  });
  await expect(restart()).rejects.toThrow("redirect " + checkoutUrl);
  expect(h.consents.mock.calls.map(([args]) => args)).toEqual(["restart-old", "restart-new"].map((id) =>
    expect.objectContaining({ p_attempt: "attempt-1", p_user: "owner-1", p_restart: id, p_plan: "studio", p_price_minor: 9900, p_price_currency: "usd" })));
});

it.each([["an open Checkout is there", { id: "cs_prior", status: "open", url: checkoutUrl, expires_at: nowS() + 20 * 60 }], ["there is none yet", null]] as const)(
  "sends the owner to no Checkout when the consent is not saved and %s", async (_label, prior) => {
    const s = stripe(prior);
    database(intent("restart-1", prior ? 5 * 60 : 0));
    h.consents.mockResolvedValue({ data: false, error: null });
    await expect(restart()).rejects.toThrow("error=restart");
    expect(s.calls.createCheckoutSession).toHaveLength(0);
  });

it("a plan that is no longer the one shown opens no Checkout", async () => {
  const s = stripe(null);
  database({ ...intent("restart-1", 0), plan: "solo" });
  await expect(restart()).rejects.toThrow("error=restart");
  expect(h.consents).not.toHaveBeenCalled();
  expect(s.calls.createCheckoutSession).toHaveLength(0);
});

describe("a restart and the $1 price", () => {
  const terms = { plan: "studio", months: 3 } as const;
  const words = { ...agreed, charge_consent: chargeConsentValue("studio", terms) };
  const coupon = { id: "hone_1usd_studio_3m", valid: true, livemode: false, amount_off: 9800, currency: "usd", duration: "repeating", duration_in_months: 3 };
  const open = (prior: Prior | (NonNullable<Prior> & { metadata: Record<string, string> }) = null) => {
    const s = fakeBilling({ prices: { [STUDIO_PRICE]: price({ id: STUDIO_PRICE, unit_amount: 9900 }) }, checkoutUrl, prior, coupon });
    h.billing.mockReturnValue(s);
    return s;
  };

  it("an offer accepted after the subscription ended is used", async () => {
    h.offer.mockResolvedValue({ ...terms, acceptedAt: "2026-12-21T00:00:00Z" });
    const s = open();
    database(intent("restart-1", 0));
    await expect(restart(words)).rejects.toThrow("redirect " + checkoutUrl);
    expect(s.calls.createCheckoutSession).toEqual([expect.objectContaining({ coupon: coupon.id })]);
    await expect(restart()).rejects.toThrow("error=charge");
  });

  it("an offer from before it ended is over: the standard price, no coupon", async () => {
    h.offer.mockResolvedValue({ ...terms, acceptedAt: "2026-12-19T00:00:00Z" });
    const s = open();
    database(intent("restart-1", 0));
    await expect(restart(words)).rejects.toThrow("error=charge");
    await expect(restart()).rejects.toThrow("redirect " + checkoutUrl);
    expect(s.calls.createCheckoutSession).toHaveLength(1);
    expect(s.calls.createCheckoutSession[0]).not.toHaveProperty("coupon");
  });

  it.each([["new", null, 0], ["open", { id: "cs_test_1", status: "open", url: checkoutUrl, expires_at: nowS() + 20 * 60, metadata: {} }, 5 * 60]] as const)(
    "an offer accepted in another tab meanwhile closes the %s Checkout at the full price", async (_what, prior, age) => {
      h.again.mockResolvedValue({ ...terms, acceptedAt: "2026-12-21T00:00:00Z" });
      const s = open(prior && { ...prior, metadata: {} });
      database(intent("restart-1", age));
      await expect(restart()).rejects.toThrow("error=charge");
      expect(s.calls.closeCheckout).toEqual(["cs_test_1"]);
      h.again.mockRejectedValue(new Error("socket"));
      await expect(restart()).rejects.toThrow("error=restart");
    });

  it.each([[30, "restart-wait"], [90, "restart-wait"], [150, null]])("a page that was closed %s seconds after the first try: the owner reads the right reason, or gets a new page", async (age, reason) => {
    const s = open({ id: "cs_closed", status: "expired", url: null, expires_at: nowS() });
    database(intent("restart-1", age), intent("restart-2", 0));
    await expect(restart()).rejects.toThrow(reason ? "error=" + reason : "redirect " + checkoutUrl);
    expect(s.calls.createCheckoutSession).toHaveLength(reason ? 0 : 1);
  });

  it("an open Checkout at the standard price is not opened for the offer", async () => {
    h.offer.mockResolvedValue({ ...terms, acceptedAt: "2026-12-21T00:00:00Z" });
    const s = open({ id: "cs_prior", status: "open", url: "https://checkout.stripe.test/c/standard", expires_at: nowS() + 20 * 60, metadata: {} });
    database(intent("restart-1", 5 * 60));
    await expect(restart(words)).rejects.toThrow(/^redirect (?!.*standard)/);
    expect(s.calls.createCheckoutSession).toHaveLength(0);
  });
});
