import { beforeEach, describe, expect, it, vi } from "vitest";
import { subscription } from "./fixtures";

const stripe = vi.hoisted(() => ({ subscribers: vi.fn() }));
vi.mock("@/lib/auth/require-platform-admin", () => ({ requirePlatformAdmin: vi.fn() }));
vi.mock("@/lib/subscriptions/billing-client", () => ({ createBillingStripeClient: () => stripe }));
import { monthlyTotal, readRenewals, stripePage } from "@/lib/admin/renewals";

const item = (over = {}) => ({ price: { id: "price", currency: "usd", unit_amount: 4900, livemode: false, recurring: { interval: "month", interval_count: 1 } }, quantity: 1, current_period_end: 1_800_000_000, ...over });
const sub = (id: string, over = {}) => ({ subscription: { id, cancel_at: null, cancel_at_period_end: false, items: [item()], ...over } });

beforeEach(() => {
  vi.stubEnv("HONE_BILLING_STRIPE_SECRET_KEY", "sk_test_not_used");
  stripe.subscribers.mockReset().mockResolvedValue({ list: [sub("sub_1"), sub("sub_2", { cancel_at_period_end: true })], more: false });
});

describe("renewals from Stripe", () => {
  it("a planned end has no renewal, and the total counts running subscriptions only", async () => {
    const read = (await readRenewals())!;
    expect(read.live).toBe(false);
    expect(read.answer!.of.get("sub_1")).toEqual({ renewsAt: new Date(1_800_000_000_000).toISOString(), monthlyCents: 4900, currency: "usd" });
    expect(read.answer!.of.get("sub_2")!.renewsAt).toBeNull();
    const list = [subscription(), subscription({ subscription: "sub_2", status: "canceling" }), subscription({ subscription: "sub_3", status: "canceled" }), subscription({ subscription: "sub_1", status: "paused" })];
    expect(monthlyTotal(list, read.answer)).toBe(14700);
    expect(monthlyTotal([], read.answer)).toBe(0);
  });

  it("a subscription Stripe did not list, or a price that is not monthly, makes the total unknown", async () => {
    stripe.subscribers.mockResolvedValue({ list: [sub("sub_1", { items: [item({ price: { ...item().price, recurring: { interval: "year", interval_count: 1 } } })] })], more: false });
    const { answer } = (await readRenewals())!;
    expect(monthlyTotal([subscription()], answer)).toBeNull();
    expect(monthlyTotal([subscription({ subscription: "sub_9" })], answer)).toBeNull();
    expect(monthlyTotal([subscription()], null)).toBeNull();
  });

  it("no key and no answer are two things, and neither is a zero", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    stripe.subscribers.mockRejectedValue(new Error("down"));
    expect(await readRenewals()).toEqual({ live: false, answer: null });
    vi.stubEnv("HONE_BILLING_STRIPE_SECRET_KEY", "");
    expect(await readRenewals()).toBeNull();
  });

  it("links to the right side of Stripe", () => {
    expect(stripePage(true, "subscriptions", "sub_1")).toBe("https://dashboard.stripe.com/subscriptions/sub_1");
    expect(stripePage(false, "customers", "cus_1")).toBe("https://dashboard.stripe.com/test/customers/cus_1");
  });
});
