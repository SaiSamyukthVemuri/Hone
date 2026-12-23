import Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const accept = vi.hoisted(() => ({ error: null as unknown }));
vi.mock("@/lib/subscriptions/paid-signup", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/subscriptions/paid-signup")>()),
  acceptBillingInvoice: async () => {
    throw accept.error;
  },
}));
vi.mock("@/lib/subscriptions/billing-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/subscriptions/billing-client")>()),
  createBillingStripeClient: () => ({}),
}));

const { POST } = await import("@/app/api/billing/webhook/route");

function deliver() {
  return POST(
    new Request("http://localhost/api/billing/webhook", {
      method: "POST",
      headers: { "stripe-signature": "t=1,v1=x" },
      body: "{}",
    }),
  );
}

function missing() {
  return new Stripe.errors.StripeInvalidRequestError({
    type: "invalid_request_error",
    code: "resource_missing",
    message: "No such subscription",
    statusCode: 404,
  });
}

let errors: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.stubEnv("HONE_SELF_SERVE_CHECKOUT_ENABLED", "true");
  vi.stubEnv("HONE_BILLING_WEBHOOK_SECRET", "whsec_test");
  vi.stubEnv("HONE_BILLING_STRIPE_SECRET_KEY", "sk_test_fixture");
  errors = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  errors.mockRestore();
  vi.unstubAllEnvs();
});

const events = () => errors.mock.calls.map(([line]: unknown[]) => (JSON.parse(String(line)) as { event: string }).event);

describe("billing webhook when Stripe no longer has the object", () => {
  it("under a live key answers 503: Stripe keeps live invoices and subscriptions, so the key is another account's", async () => {
    vi.stubEnv("HONE_BILLING_STRIPE_SECRET_KEY", "sk_live_fixture");
    accept.error = missing();
    expect((await deliver()).status).toBe(503);
    expect(events()).toEqual(["billing_webhook_object_missing"]);
  });

  it("under a test key answers 200 so Stripe stops retrying, and logs billing_webhook_object_missing for monitoring", async () => {
    accept.error = missing();
    expect((await deliver()).status).toBe(200);
    expect(events()).toEqual(["billing_webhook_object_missing"]);
  });

  it("any other failure stays a retried 503 and is not logged as a missing object", async () => {
    accept.error = new Error("billing_store_unavailable");
    expect((await deliver()).status).toBe(503);
    expect(events()).not.toContain("billing_webhook_object_missing");
  });
});
