import { renderToReadableStream } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { inDays, record, subscription } from "@/tests/lib/admin/fixtures";
import AdminIndexPage from "@/app/admin/page";
import SubscriptionsPage from "@/app/admin/subscriptions/page";
import { SubscriptionSection } from "@/app/admin/studios/[id]/subscription-section";
import { loadOverview } from "@/lib/admin/attention-reads";
import { readHeldPurchases, readSubscriptions } from "@/lib/admin/console-reads";
import { readRenewals, readStripeBilling } from "@/lib/admin/renewals";

vi.mock("next/navigation", async (original) => ({ ...await original<typeof import("next/navigation")>(), useRouter: () => ({ refresh: () => undefined }) }));
vi.mock("@/lib/auth/require-platform-admin", () => ({ requirePlatformAdmin: vi.fn() }));
vi.mock("@/lib/admin/attention-reads", () => ({ loadOverview: vi.fn() }));
vi.mock("@/lib/admin/console-reads", () => ({ readHeldPurchases: vi.fn(), readSubscriptions: vi.fn() }));
vi.mock("@/lib/admin/renewals", async (original) => ({ ...await original<typeof import("@/lib/admin/renewals")>(), readRenewals: vi.fn(), readStripeBilling: vi.fn() }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({ from: () => { const q = { select: () => q, order: () => q, range: async () => ({ data: [{ id: "s1", name: "Example studio" }], error: null }), eq: () => q, ilike: () => q, limit: async () => ({ data: [{ studio_id: "s2" }], error: null }) }; return q; } }),
}));

const html = async (page: Promise<React.ReactNode>) => (await new Response(await renderToReadableStream(await page)).text()).replaceAll("<!-- -->", "");
const renewal = { renewsAt: inDays(12), monthlyCents: 4900, currency: "usd" };
beforeEach(() => {
  vi.mocked(loadOverview).mockResolvedValue({ studios: [record()], attention: [], unread: [] });
  vi.mocked(readHeldPurchases).mockResolvedValue([]);
  vi.mocked(readSubscriptions).mockResolvedValue([subscription()]);
  vi.mocked(readRenewals).mockResolvedValue({ live: false, answer: { of: new Map([["sub_1", renewal]]), more: false } });
  vi.mocked(readStripeBilling).mockResolvedValue({ live: false, answer: { renewsAt: inDays(12), hasCard: true, invoices: [{ id: "in_1", date: 1_790_000_000, total: 5537, tax: 637, credited: 0, currency: "usd", status: "paid", pdf: null, hosted: null, payable: false, former: false }] } });
});

describe("Overview", () => {
  it("a quiet day says so, and each number opens its list", async () => {
    const text = await html(AdminIndexPage());
    expect(text).toContain("Nothing right now.");
    for (const href of ["/admin/studios", "/admin/studios?status=active", "/admin/studios?plan=paid"]) expect(text).toContain(`href="${href}"`);
  });
  it("a source that was not read is named, and never reads as a quiet day or a zero", async () => {
    vi.mocked(loadOverview).mockResolvedValue({ studios: [record({ lifecycle: { key: "unknown", stopsAt: null } })], attention: [], unread: ["alerts"] });
    const text = await html(AdminIndexPage());
    expect(text).toContain("Could not read: alerts");
    expect(text).not.toContain("Nothing right now.");
    expect(text).toContain(">Unknown<");
  });
  it("shows twelve items and folds the rest", async () => {
    vi.mocked(loadOverview).mockResolvedValue({ studios: [], unread: [], attention: Array.from({ length: 14 }, (_, i) => ({ key: String(i), tone: "danger" as const, title: "Item " + i, facts: [], href: "/admin/ops-alerts" })) });
    expect(await html(AdminIndexPage())).toContain("2 more");
  });
});

describe("Subscriptions", () => {
  it("lists plan, price, state and a link to Stripe", async () => {
    const text = await html(SubscriptionsPage());
    for (const part of ["Example studio", "Solo, $49.00 USD", "Renews", "$49.00 USD a month", "1 running", "Stripe test account", "https://dashboard.stripe.com/test/subscriptions/sub_1"]) expect(text).toContain(part);
    expect(text).not.toContain("Paid, but on hold");
  });
  it("without an answer from Stripe the total and the dates are unknown", async () => {
    vi.mocked(readRenewals).mockResolvedValue({ live: true, answer: null });
    const text = await html(SubscriptionsPage());
    for (const part of ["Stripe did not answer", "Monthly total unknown", "Renewal date unknown"]) expect(text).toContain(part);
    expect(text).not.toContain("$0.00");
  });
  it("an unread list is an error, not an empty list", async () => {
    vi.mocked(readSubscriptions).mockResolvedValue(null);
    vi.mocked(readHeldPurchases).mockResolvedValue(null);
    const text = await html(SubscriptionsPage());
    expect(text).toContain("The subscriptions could not be read");
    expect(text).toContain("The payments on hold could not be read");
    expect(text).not.toContain("No subscriptions yet");
  });
  it("a payment on hold says what to do", async () => {
    vi.mocked(readHeldPurchases).mockResolvedValue([{ id: "h", heldAt: inDays(-1), reason: "seat_limit", plan: "solo", studioName: "Held studio", ownerEmail: "o@example.test", targetStudioId: null, customer: "cus_2", subscription: "sub_2" }]);
    const text = await html(SubscriptionsPage());
    expect(text).toContain("Held studio");
    expect(text).toContain("do not fit the plan that was paid");
    for (const part of ["Settle this payment", "Link it to a studio", "Open a new studio", "the money was given back"]) expect(text).toContain(part);
  });
});

describe("the subscription of one studio", () => {
  const section = () => html(SubscriptionSection({ studioId: "s1" }));
  it("shows the card, the invoices and both Stripe pages", async () => {
    const text = await section();
    for (const part of ["A card is on file.", "$55.37 USD", "Paid", "/test/customers/cus_1", "/test/invoices/in_1", "Only the owner can change or cancel the plan"]) expect(text).toContain(part);
  });
  it("is absent without a subscription and an error when unread", async () => {
    vi.mocked(readSubscriptions).mockResolvedValue([]);
    expect(await section()).toBe("");
    vi.mocked(readSubscriptions).mockResolvedValue(null);
    expect(await section()).toContain("The subscription could not be read");
  });
  it("says so when Stripe did not answer", async () => {
    vi.mocked(readStripeBilling).mockResolvedValue({ live: false, answer: null });
    const text = await section();
    expect(text).toContain("Stripe did not answer");
    expect(text).not.toContain("No card is on file.");
  });
});
