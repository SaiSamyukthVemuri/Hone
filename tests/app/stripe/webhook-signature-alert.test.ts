import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const CONSTRUCT_EVENT = vi.fn();
const SIGNAL = vi.fn(async () => undefined);
vi.mock("@/lib/stripe/server", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/stripe/server")>()),
  getStripe: () => ({ webhooks: { constructEvent: CONSTRUCT_EVENT }, paymentMethods: { retrieve: vi.fn() } }),
}));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: vi.fn(async () => {}), recordOpsAlertDurably: vi.fn(async () => true) }));
vi.mock("@/lib/analytics/server", () => ({ captureServerEvent: vi.fn() }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => { throw new Error("no database read before the signature is verified"); } }));
vi.mock("@/lib/billing/stripe-signature-alert", () => ({ signalStripeSignatureFailure: SIGNAL }));

async function post(headers: Record<string, string> = { "stripe-signature": "t=1,v1=forged" }) {
  const mod = await import("@/app/api/stripe/webhook/route");
  return mod.POST(new Request("https://hone.care/api/stripe/webhook", { method: "POST", headers, body: "{}" }));
}

beforeEach(() => {
  vi.resetModules();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_test");
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_x");
});
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); vi.restoreAllMocks(); });

describe("Stripe webhook signature failures raise a signal", () => {
  it("a signature that does not verify signals signature_invalid and still answers 400", async () => {
    CONSTRUCT_EVENT.mockImplementation(() => { throw Object.assign(new Error("No signatures found"), { type: "StripeSignatureVerificationError" }); });
    expect((await post()).status).toBe(400);
    expect(SIGNAL).toHaveBeenCalledWith("signature_invalid");
  });
  it("a missing webhook secret signals secret_unavailable", async () => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "");
    expect((await post()).status).toBe(400);
    expect(SIGNAL).toHaveBeenCalledWith("secret_unavailable");
    expect(CONSTRUCT_EVENT).not.toHaveBeenCalled();
  });
  it("a request with no signature header at all is not signalled, so scanners cannot raise it", async () => {
    expect((await post({})).status).toBe(400);
    expect(SIGNAL).not.toHaveBeenCalled();
  });
  it("a signal that throws never changes the answer", async () => {
    CONSTRUCT_EVENT.mockImplementation(() => { throw new Error("bad"); });
    SIGNAL.mockRejectedValueOnce(new Error("signal down"));
    expect((await post()).status).toBe(400);
  });
});
