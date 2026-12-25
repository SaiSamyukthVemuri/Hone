import { beforeEach, describe, expect, it, vi } from "vitest";

const stripe = vi.hoisted(() => ({ billingProfile: vi.fn(), billingInvoices: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/require-platform-admin", () => ({ requirePlatformAdmin: vi.fn() }));
vi.mock("@/lib/subscriptions/billing-client", () => ({ createBillingStripeClient: () => stripe }));
import { readStripeBilling } from "@/lib/admin/renewals";
import { stripePage } from "@/lib/admin/stripe-page";

const of = { customer: "cus_1", subscription: "sub_1" };
beforeEach(() => {
  vi.stubEnv("HONE_BILLING_STRIPE_SECRET_KEY", "sk_test_not_used");
  stripe.billingProfile.mockReset().mockResolvedValue({ renews: 1_800_000_000, hasMethod: true });
  stripe.billingInvoices.mockReset().mockResolvedValue({ rows: [] });
});

describe("one studio's billing from Stripe", () => {
  it("gives the renewal date and whether a card is on file", async () => {
    expect(await readStripeBilling(of)).toEqual({ live: false, answer: { renewsAt: new Date(1_800_000_000_000).toISOString(), hasCard: true, invoices: [] } });
  });
  it("no key and no answer are two things", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    stripe.billingProfile.mockRejectedValue(new Error("down"));
    expect(await readStripeBilling(of)).toEqual({ live: false, answer: null });
    vi.stubEnv("HONE_BILLING_STRIPE_SECRET_KEY", "");
    expect(await readStripeBilling(of)).toBeNull();
  });
  it("links to the right side of Stripe", () => {
    expect(stripePage(true, "subscriptions", "sub_1")).toBe("https://dashboard.stripe.com/subscriptions/sub_1");
    expect(stripePage(false, "customers", "cus_1")).toBe("https://dashboard.stripe.com/test/customers/cus_1");
  });
});
