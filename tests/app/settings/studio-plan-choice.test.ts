import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({
  offer: null as unknown,
  role: "owner", billing: { billing: null as unknown, error: false }, answers: {} as Record<string, unknown>, email: "owner@example.test",
  country: { ok: true, jurisdiction: {} } as { ok: boolean; reason?: string },
}));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("not found"); }, redirect: vi.fn(), useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/supabase/queries", () => ({ requirePractitionerWithStudio: async () => ({ practitioner: { role: h.role }, studio: { id: "s1", name: "Glow", timezone: "UTC" } }) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: async (fn: string) => ({ data: h.answers[fn] ?? null, error: null }), auth: { getUser: async () => ({ data: { user: { email: h.email } } }) } }) }));
vi.mock("@/lib/subscriptions/owner-billing", () => ({ readOwnerBilling: async () => h.billing, readOwnerProviderIds: async () => null, readSoloImpact: async () => null }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ from: () => { const q = { select: () => q, eq: () => q, maybeSingle: async () => h.offer }; return q; } }) }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({ getStudioPaymentJurisdiction: async () => h.country }));
vi.mock("@/app/(auth)/no-access/checkout-action", () => ({ beginStudioPlanCheckout: async () => {} }));
vi.mock("@/app/(app)/settings/subscription/actions", () => ({}));
import SubscriptionPage from "@/app/(app)/settings/subscription/page";
import { SETTINGS_NAV } from "@/lib/settings/nav-registry";

const page = async (query: Record<string, string> = {}) => renderToStaticMarkup(await SubscriptionPage({ searchParams: Promise.resolve(query) }));
const inNav = () => SETTINGS_NAV.find((entry) => entry.id === "subscription")!.visibleWhen!({ role: "owner", studio: { id: "s1" } } as never);
const ended = { last_day: "2026-10-01", ends_at: "2026-10-02T04:00:00Z" };

beforeEach(() => {
  vi.unstubAllEnvs();
  Object.assign(h, { offer: { data: null, error: null }, role: "owner", billing: { billing: null, error: false }, answers: {}, email: "owner@example.test", country: { ok: true } });
});
const openFor = (email: string) => {
  vi.stubEnv("HONE_BILLING_ACCEPTANCE_EMAILS", email);
  vi.stubEnv("HONE_BILLING_WEBHOOK_SECRET", "whsec_test");
};

describe("Settings, Subscription for a studio without one", () => {
  it("with plans closed it does not exist, so nothing changes for a studio on the day of the release", async () => {
    await expect(page()).rejects.toThrow("not found");
    expect(await inNav()).toBe(false);
    openFor("somebody-else@example.test");
    await expect(page()).rejects.toThrow("not found");
    expect(await inNav()).toBe(false);
  });

  it("an owner who may buy sees both plans, both consents and what a later cancellation means", async () => {
    openFor(h.email);
    const html = await page({ plan: "studio" });
    expect(await inNav()).toBe(true);
    expect(html).toContain("Glow has no subscription.");
    expect(html).toContain('name="charge_consent"');
    expect(html).toContain('name="consent"');
    expect(html).toContain("Your clients, team and records stay as they are.");
    expect(html).toContain("new bookings and chart entries pause at the end of the paid month");
    expect(html).not.toContain('name="country"');
    expect(html.match(/type="submit"/g)).toHaveLength(1);
  });

  it("shows the $1 price the owner accepted, on its plan only", async () => {
    openFor(h.email);
    h.offer = { data: { plan: "solo", offer_months: 3, accepted_at: "2026-12-25T00:00:00Z" }, error: null };
    const html = await page();
    expect(html).toContain("Solo, $1 USD/month for 3 months, then $49 USD/month");
    expect(html).toContain("at $1 USD a month for the first 3 months and at $49 USD a month after them");
    expect(html).toContain("Studio, $99 USD/month");
    expect(await page({ plan: "studio" })).toContain("Today you pay $99 USD for the first month of the Studio plan");
  });

  it("an accepted agreement at the standard price has its plan chosen already", async () => {
    openFor(h.email);
    h.answers.my_new_offer = { offer: null, agreed: { plan: "solo", headline: "Solo for $49 USD per month." }, running: false };
    expect(await page()).toContain("Today you pay $49 USD for the first month of the Solo plan");
  });

  it("a database without offers yet shows the plans as before", async () => {
    openFor(h.email);
    h.offer = { data: null, error: { code: "42703" } };
    expect(await page()).toContain("Solo, $49 USD/month");
  });

  it("asks where the studio is only when Hone does not know", async () => {
    openFor(h.email);
    h.country = { ok: false, reason: "missing" };
    expect(await page()).toContain('name="country"');
    h.country = { ok: false, reason: "read_failed" };
    expect(await page()).not.toContain('name="country"');
  });

  it("an owner whose access ended always finds the page, also while plans are closed", async () => {
    h.answers.my_access_ending = ended;
    expect(await inNav()).toBe(true);
    const html = await page();
    expect(html).toContain("hello@hone.care");
    expect(html).not.toContain("<form");
  });

  it("after the payment it waits for the confirmation and offers no second payment", async () => {
    openFor(h.email);
    const html = await page({ reason: "confirming-payment" });
    expect(html).toContain("We are confirming your payment.");
    expect(html).not.toContain("<form");
  });

  it("a refusal is said in words, and an unknown one says nothing", async () => {
    openFor(h.email);
    expect(await page({ reason: "team-too-big" })).toContain("do not fit this plan");
    expect(await page({ reason: "constructor" })).not.toContain('role="alert"');
  });

  it("a failed read is an error, never an offer to buy", async () => {
    openFor(h.email);
    h.billing = { billing: null, error: true };
    const html = await page();
    expect(html).toContain("load your subscription");
    expect(html).not.toContain("<form");
  });

  it("is for owners", async () => {
    openFor(h.email);
    h.role = "practitioner";
    expect(await page()).toContain("Only studio owners can manage billing.");
  });
});
