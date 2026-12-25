import { beforeEach, describe, expect, it, vi } from "vitest";

const create = vi.fn();
const retrieve = vi.fn();
const settings = vi.fn();
const subRetrieve = vi.fn();
const subUpdate = vi.fn();
vi.mock("stripe", () => ({
  default: class {
    on() {}
    prices = { retrieve };
    checkout = { sessions: { create } };
    subscriptions = { retrieve: subRetrieve, update: subUpdate };
    tax = { settings: { retrieve: settings } };
  },
}));

import { createBillingStripeClient } from "@/lib/subscriptions/billing-client";
import { createSubscriptionCheckout } from "@/lib/subscriptions/checkout-session";
import { PLANS } from "@/lib/subscriptions/plans";

const SOLO = "price_1SoloSoloSoloSolo";
const STUDIO = "price_1StudioStudioStudio";
const ENV = {
  HONE_SELF_SERVE_CHECKOUT_ENABLED: "true",
  HONE_BILLING_STRIPE_SECRET_KEY: "sk_test_unit",
  HONE_BILLING_WEBHOOK_SECRET: "whsec_unit",
  HONE_STRIPE_PRICE_SOLO: SOLO,
  HONE_STRIPE_PRICE_STUDIO: STUDIO,
} as const;
const ATTEMPT = "00000000-0000-4000-8000-000000000001";
const SESSION = { id: "cs_test_1", url: "https://checkout.stripe.com/c/pay/cs_test_1" };
const metadata = { hone_attempt_id: ATTEMPT, hone_user_id: "user-1", hone_plan: "solo" };
const subscription = (plan: "solo" | "studio") => ({
  id: "sub_1", livemode: false, customer: "cus_1", status: "active", cancel_at: null, cancel_at_period_end: false, pending_update: null, schedule: null,
  metadata: { ...metadata, hone_plan: plan },
  items: { has_more: false, data: [{ id: "si_1", quantity: 1, price: { id: plan === "solo" ? SOLO : STUDIO, livemode: false } }] },
});
const price = (behavior: string) => (id: string) => Promise.resolve({
  id, active: true, currency: "usd", type: "recurring", livemode: false, tax_behavior: behavior, product: { tax_code: "txcd_10103001" },
  unit_amount: PLANS[id === STUDIO ? "studio" : "solo"].unitAmount, recurring: { interval: "month", interval_count: 1 },
});
const taxDefault = (tax_behavior: string | null, livemode = false) =>
  settings.mockResolvedValue({ livemode, status: "active", status_details: {}, head_office: null, defaults: { tax_code: null, tax_behavior } });

const buy = (over = {}) => createSubscriptionCheckout({
  client: createBillingStripeClient(ENV), env: ENV, plan: "solo", origin: "https://app.example.test",
  user: { id: "user-1", email: "owner@example.test" }, attemptId: ATTEMPT, generation: 1, nowSeconds: 1_800_000_000, ...over,
});
const outcome = async (run: ReturnType<typeof buy>) => run.then((r) => (r.ok ? "accepted" : r.reason));
const PATHS: Record<string, { run: () => Promise<string>; refused: string; sent: typeof create }> = {
  "first payment": { run: () => outcome(buy()), refused: "price_tax_behavior", sent: create },
  restart: { run: () => outcome(buy({ restart: { id: "restart-1", customer: "cus_1" } })), refused: "price_tax_behavior", sent: create },
  "plan change": {
    run: () => createBillingStripeClient(ENV).applyOwnerChange({ id: "change-1", plan: "solo", target: "studio", user: "user-1", attempt: ATTEMPT, subscription: "sub_1", customer: "cus_1" })
      .then((r) => (r === "applied" ? "accepted" : r), (e: Error) => e.message),
    refused: "Unexpected tier price", sent: subUpdate,
  },
};

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  for (const f of [create, retrieve, settings, subRetrieve, subUpdate]) f.mockReset();
  create.mockResolvedValue(SESSION);
  subRetrieve.mockResolvedValue(subscription("solo"));
  subUpdate.mockResolvedValue(subscription("studio"));
});

describe.each(Object.entries(PATHS))("a price without its own tax setting, %s", (_name, { run, refused, sent }) => {
  it.each(["exclusive", "inferred_by_currency"])("is accepted when the account default is %s", async (behavior) => {
    retrieve.mockImplementation(price("unspecified"));
    taxDefault(behavior);
    expect(await run()).toBe("accepted");
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["inclusive", () => taxDefault("inclusive")],
    ["not set", () => taxDefault(null)],
    ["a word Hone does not know", () => taxDefault("something_new")],
    ["from the other Stripe mode", () => taxDefault("exclusive", true)],
    ["not readable", () => settings.mockRejectedValue(new Error("no permission"))],
  ])("is refused when the account default is %s", async (_case, arrange) => {
    retrieve.mockImplementation(price("unspecified"));
    arrange();
    expect(await run()).toBe(refused);
    expect(sent).not.toHaveBeenCalled();
  });

  it("reads the default again each time", async () => {
    retrieve.mockImplementation(price("unspecified"));
    taxDefault("exclusive");
    expect(await run()).toBe("accepted");
    taxDefault("inclusive");
    expect(await run()).toBe(refused);
  });

  it.each([["exclusive", "accepted"], ["inclusive", refused]])("lets a price that says %s decide for itself", async (own, expected) => {
    retrieve.mockImplementation(price(own));
    taxDefault(own === "exclusive" ? "inclusive" : "exclusive");
    expect(await run()).toBe(expected);
    expect(settings).not.toHaveBeenCalled();
  });
});
