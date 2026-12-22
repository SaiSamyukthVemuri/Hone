import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  event: null as unknown,
  outcomes: [] as string[],
  order: [] as string[],
  alerts: [] as unknown[],
}));
vi.mock("@/lib/stripe/webhook-platform", () => ({
  currentWebhookPlatform: () => "CA",
  usWebhookStudioPlatform: async () => "ok",
  webhookSecretVariable: () => "SYNTHETIC_WEBHOOK_SECRET",
  webhookStripe: () => ({ webhooks: { constructEvent: () => h.event } }),
}));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: async (a: unknown) => { h.alerts.push(a); } }));
vi.mock("@/lib/analytics/server", () => ({ captureServerEvent: () => undefined }));
vi.mock("@/lib/billing/card-change-notification", () => ({ ensureCardChangeNotification: async () => ({}) }));
vi.mock("@/lib/billing/refund-confirmation-email", () => ({
  notifyClientsOfStripeRefundEventSafely: async (_event: unknown, studioId: string) => {
    h.order.push(`notice:${studioId}`);
    return h.outcomes;
  },
}));
vi.mock("@/lib/billing/payment-webhook-reconciliation", async (actual) => ({
  ...(await actual<typeof import("@/lib/billing/payment-webhook-reconciliation")>()),
  handleRefundStatusEvent: async () => { h.order.push("refund recorded"); return {}; },
  handleChargeRefunded: async () => { h.order.push("refund recorded"); return {}; },
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => {
    const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: { studio_id: "studio-1", stripe_platform: null }, error: null }) };
    return {
      from: () => q,
      rpc: async (name: string) => {
        h.order.push(name);
        return name === "claim_stripe_event" ? { data: [{ claimed_by_this_request: true, claim_token: "t1" }], error: null } : { data: null, error: null };
      },
    };
  },
}));

const { POST } = await import("@/app/api/stripe/webhook/route");
const deliver = () => POST(new Request("https://app.example.test/api/stripe/webhook", { method: "POST", body: "{}", headers: { "stripe-signature": "s" } }));

beforeEach(() => {
  vi.stubEnv("SYNTHETIC_WEBHOOK_SECRET", "synthetic");
  h.outcomes = [];
  h.order = [];
  h.alerts = [];
});

describe.each(["refund.updated", "charge.refunded"])("%s: the client refund email", (type) => {
  beforeEach(() => {
    h.event = { id: "evt_1", type, account: "acct_1", livemode: false, data: { object: {} } };
  });

  it("a temporary email failure asks Stripe to redeliver, after the refund is recorded, with no critical alert", async () => {
    h.outcomes = ["send_retry"];
    expect((await deliver()).status).toBe(500);
    expect(h.order).toEqual(["claim_stripe_event", "refund recorded", "notice:studio-1", "release_stripe_event_claim_with_error"]);
    expect(h.alerts).toEqual([]);
  });

  it.each([[[]], [["sent"]], [["send_failed"]], [["duplicate"]], [["claim_failed"]], [["read_failed"]], [["error"]]])("the final outcomes %j are acknowledged", async (outcomes) => {
    h.outcomes = outcomes as string[];
    expect((await deliver()).status).toBe(200);
    expect(h.order.at(-1)).toBe("mark_stripe_event_processed");
  });
});
