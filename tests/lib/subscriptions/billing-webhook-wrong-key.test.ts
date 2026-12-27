import Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ENV_ON } from "./helpers/fake-billing-client";

// The billing key can be replaced by one of the wrong mode while paying studios exist. A correctly signed live event
// may carry real money, so it must stay with Stripe (503) until the key is right. Real signatures, no network.

const admin = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: admin }));

const { POST } = await import("@/app/api/billing/webhook/route");

const SECRET = "whsec_fixture";
function deliver(over: Record<string, unknown>, signature?: string) {
  const body = JSON.stringify({
    id: "evt_1", object: "event", type: "invoice.paid", created: 1_800_000_000, livemode: true,
    data: { object: { id: "in_1", object: "invoice", parent: { subscription_details: { subscription: "sub_1" } } } }, ...over,
  });
  return POST(new Request("http://localhost/api/billing/webhook", {
    method: "POST", body,
    headers: { "stripe-signature": signature ?? Stripe.webhooks.generateTestHeaderString({ payload: body, secret: SECRET }) },
  }));
}

let logs: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  admin.mockReset();
  for (const [key, value] of Object.entries(ENV_ON)) vi.stubEnv(key, value);
  vi.stubEnv("HONE_BILLING_WEBHOOK_SECRET", SECRET);
  vi.stubEnv("HONE_SELF_SERVE_CHECKOUT_ENABLED", "false");
  vi.stubEnv("HONE_BILLING_RUNTIME_ENABLED", "true");
  vi.stubEnv("HONE_BILLING_ACCOUNT_ID", "acct_hone");
  logs = vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  logs.mockRestore();
  vi.unstubAllEnvs();
});

describe("a signed event that does not match the configured billing key", () => {
  it.each(["invoice.paid", "invoice.payment_failed", "customer.subscription.updated", "customer.subscription.deleted"])(
    "a live %s under a test key answers 503, is logged and touches nothing",
    async (type) => {
      expect((await deliver({ type })).status).toBe(503);
      expect(admin).not.toHaveBeenCalled();
      expect(logs.mock.calls.map(([line]: unknown[]) => (JSON.parse(String(line)) as { event: string }).event))
        .toEqual(["billing_webhook_live_event_under_test_key"]);
    },
  );

  it("a live event that names Hone's own billing account under a test key also answers 503", async () => {
    expect((await deliver({ account: "acct_hone" })).status).toBe(503);
  });

  it("a test event under a live key carries no money and answers 200", async () => {
    vi.stubEnv("HONE_BILLING_STRIPE_SECRET_KEY", "sk_live_fixture");
    expect((await deliver({ livemode: false })).status).toBe(200);
    expect(admin).not.toHaveBeenCalled();
  });

  it("an event naming another account is not Hone's subscription and answers 200 under either key", async () => {
    expect((await deliver({ account: "acct_studio" })).status).toBe(200);
    vi.stubEnv("HONE_BILLING_STRIPE_SECRET_KEY", "sk_live_fixture");
    expect((await deliver({ account: "acct_studio" })).status).toBe(200);
    expect(admin).not.toHaveBeenCalled();
  });

  it("an event naming another account leaves one log line with ids only", async () => {
    expect((await deliver({ account: "acct_studio" })).status).toBe(200);
    expect(logs).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(logs.mock.calls[0][0]))).toEqual({
      event: "billing_webhook_other_account", stripe_event_id: "evt_1", account_id: "acct_studio", timestamp: expect.any(String),
    });
  });

  it("a bad signature is still refused first", async () => {
    expect((await deliver({}, "t=1,v1=bad")).status).toBe(400);
  });
});
