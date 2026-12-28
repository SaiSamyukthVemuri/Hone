import Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ENV_ON } from "./helpers/fake-billing-client";

const h = vi.hoisted(() => ({ alert: vi.fn(), answer: { status: 403, type: "" }, asked: [] as string[] }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/ops/alerts", async (original) => ({ ...(await original<typeof import("@/lib/ops/alerts")>()), recordOpsAlertDurably: h.alert }));
vi.mock("stripe", async (original) => {
  const { default: Real } = await original<typeof import("stripe")>();
  return {
    default: class extends Real {
      constructor(key: string, config: ConstructorParameters<typeof Real>[1]) {
        super(key, {
          ...config,
          httpClient: Real.createFetchHttpClient(async (url: string | URL | Request) => {
            h.asked.push(new URL(String(url)).pathname);
            const error = { type: h.answer.type, message: "Having the 'rak_subscription_read' permission would allow this request to continue." };
            return new Response(JSON.stringify({ error }), { status: h.answer.status, headers: { "content-type": "application/json" } });
          }),
        });
      }
    },
  };
});

import { POST } from "@/app/api/billing/webhook/route";
import { createBillingStripeClient } from "@/lib/subscriptions/billing-client";

const EVENT = JSON.stringify({
  id: "evt_1", object: "event", type: "customer.subscription.updated", created: 1_800_000_000, livemode: false, api_version: "2026-04-22.dahlia",
  data: { object: { id: "sub_1", object: "subscription", metadata: {} } },
});
const deliver = () => POST(new Request("http://localhost/api/billing/webhook", {
  method: "POST", body: EVENT,
  headers: { "stripe-signature": Stripe.webhooks.generateTestHeaderString({ payload: EVENT, secret: ENV_ON.HONE_BILLING_WEBHOOK_SECRET ?? "" }) },
}));
let lines: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  h.asked.length = 0;
  h.alert.mockReset().mockResolvedValue(true);
  for (const [name, value] of Object.entries(ENV_ON)) vi.stubEnv(name, value);
  vi.stubEnv("HONE_BILLING_STRIPE_SECRET_KEY", "rk_test_fixture");
  lines = vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
const logged = () => lines.mock.calls.map(([line]: unknown[]) => JSON.parse(String(line)) as Record<string, unknown>);

describe.each([
  [403, "invalid_request_error", "permission_missing"],
  [401, "invalid_request_error", "key_not_accepted"],
])("Stripe answers %i", (status, type, kind) => {
  beforeEach(() => { h.answer = { status, type }; });

  it("the request is not tried again at once, and the log names it without any id", async () => {
    await expect(createBillingStripeClient({ ...ENV_ON, HONE_BILLING_STRIPE_SECRET_KEY: "rk_test_fixture" }).retrieveSubscription("sub_secret1")).rejects.toThrow();
    expect(h.asked).toEqual(["/v1/subscriptions/sub_secret1"]);
    expect(logged()).toEqual([expect.objectContaining({ event: "billing_stripe_key_refused", status, method: "GET", endpoint: "/v1/subscriptions/{id}" })]);
    expect(JSON.stringify(logged())).not.toMatch(/sub_secret1|rk_test/);
  });

  it("the webhook answers 503, so Stripe sends the event again, and Hone is alerted", async () => {
    expect((await deliver()).status).toBe(503);
    expect(h.alert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      severity: "critical", event: "billing_stripe_key_refused", route: "/api/billing/webhook", safeDetails: { kind },
    }));
  });
});

it("another Stripe failure is a retried 503 without this alert", async () => {
  h.answer = { status: 400, type: "invalid_request_error" };
  expect((await deliver()).status).toBe(503);
  expect(h.alert).not.toHaveBeenCalled();
  expect(logged()).toEqual([]);
});
