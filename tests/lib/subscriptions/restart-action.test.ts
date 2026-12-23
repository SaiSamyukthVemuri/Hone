import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { restartSubscription } from "@/app/(app)/settings/subscription/actions";
import { ENV_ON, fakeBilling, price, STUDIO_PRICE } from "./helpers/fake-billing-client";

// Codex P2 (settings/subscription/actions.ts:134, raised on #1820 against code it carries from #1878): a restart retry
// more than a minute after the intent was claimed reused the claim time as "now", so the session's expiry fell under
// Stripe's 30-minute minimum. The retry must never send such an expiry, and must keep ONE live checkout per restart.
const h = vi.hoisted(() => ({ admin: vi.fn(), billing: vi.fn() }));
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
  readOwnerBilling: async () => ({ billing: { plan: "studio", status: "canceled" }, error: null }),
  readOwnerProviderIds: async () => ({ customer: "cus_1", subscription: "sub_1", invoice: null }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: "owner-1", email: "owner@example.test" } } }) } }),
}));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ rpc: h.admin }) }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://sandbox.example.test" }));
vi.mock("@/lib/subscriptions/billing-client", () => ({ createBillingStripeClient: h.billing }));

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
});
afterEach(() => vi.unstubAllEnvs());

it("a retry five minutes after a claim that never reached Stripe opens ONE session at least 30 minutes from the retry", async () => {
  const s = stripe(null);
  const old = intent("restart-old", 5 * 60);
  const fresh = intent("restart-new", 0);
  database(old, fresh);
  await expect(restartSubscription("studio-1")).rejects.toThrow("redirect " + checkoutUrl);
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
    const s = stripe(null);
    database(intent("restart-old", age), intent("restart-new", 0));
    await restartSubscription("studio-1").catch(() => undefined);
    for (const made of s.calls.createCheckoutSession) expect(made.expiresAt, `age ${age}s`).toBeGreaterThanOrEqual(nowS() + 30 * 60);
  }
});

it("a retry within a minute of the claim reuses the claim's stable Stripe key (a lost response returns the same session)", async () => {
  const s = stripe(null);
  const fresh = intent("restart-1", 20);
  database(fresh);
  await expect(restartSubscription("studio-1")).rejects.toThrow("redirect " + checkoutUrl);
  expect(s.calls.createCheckoutSession).toHaveLength(1);
  expect(s.calls.createCheckoutSession[0].expiresAt).toBe(fresh.created + 31 * 60);
  expect(claims()).toEqual([null]);
});

it("between one and two minutes after the claim, with no session found yet, it waits instead of opening a second one", async () => {
  const s = stripe(null);
  database(intent("restart-1", 90), intent("restart-new", 0));
  await expect(restartSubscription("studio-1")).rejects.toThrow("error=restart");
  expect(s.calls.createCheckoutSession).toHaveLength(0);
  expect(claims()).toEqual([null]);
});

it("reuses the intent's open session, and waits on one that is about to expire, never opening a second", async () => {
  const s = stripe({ id: "cs_prior", status: "open", url: checkoutUrl, expires_at: nowS() + 20 * 60 });
  database(intent("restart-1", 5 * 60), intent("restart-new", 0));
  await expect(restartSubscription("studio-1")).rejects.toThrow("redirect " + checkoutUrl);
  const s2 = stripe({ id: "cs_prior", status: "open", url: checkoutUrl, expires_at: nowS() + 30 });
  await expect(restartSubscription("studio-1")).rejects.toThrow("error=restart");
  expect(s.calls.createCheckoutSession).toHaveLength(0);
  expect(s2.calls.createCheckoutSession).toHaveLength(0);
  expect(claims()).toEqual([null, null]);
});

it("fails closed when the lookup for the intent's session fails", async () => {
  const s = stripe(null);
  Object.assign(s, { findAttemptSession: vi.fn().mockRejectedValue(new Error("stripe lookup timed out")) });
  database(intent("restart-1", 5 * 60), intent("restart-new", 0));
  await expect(restartSubscription("studio-1")).rejects.toThrow("error=restart");
  expect(s.calls.createCheckoutSession).toHaveLength(0);
  expect(claims()).toEqual([null]);
});

it("sends a paid restart to the restarting notice", async () => {
  const s = stripe({ id: "cs_prior", status: "complete", url: null, expires_at: nowS() - 60 });
  database(intent("restart-1", 40 * 60), intent("restart-new", 0));
  await expect(restartSubscription("studio-1")).rejects.toThrow("notice=restarting");
  expect(s.calls.createCheckoutSession).toHaveLength(0);
});

it("with no webhook signing secret, claims no restart and reopens no existing checkout", async () => {
  vi.stubEnv("HONE_BILLING_WEBHOOK_SECRET", "");
  stripe({ id: "cs_prior", status: "open", url: checkoutUrl, expires_at: nowS() + 20 * 60 });
  database(intent("restart-1", 5 * 60), intent("restart-new", 0));
  await expect(restartSubscription("studio-1")).rejects.toThrow("error=restart");
  expect(claims()).toEqual([]);
});
