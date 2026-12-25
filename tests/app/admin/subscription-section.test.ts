import { renderToReadableStream } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { inDays, subscription } from "@/tests/lib/admin/fixtures";
import { SubscriptionSection } from "@/app/admin/studios/[id]/subscription-section";
import { readSubscriptions } from "@/lib/admin/console-reads";
import { readStripeBilling } from "@/lib/admin/renewals";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/require-platform-admin", () => ({ requirePlatformAdmin: vi.fn() }));
vi.mock("@/lib/admin/console-reads", () => ({ readSubscriptions: vi.fn() }));
vi.mock("@/lib/admin/renewals", () => ({ readStripeBilling: vi.fn() }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({}) }));

const html = async (page: Promise<React.ReactNode>) => (await new Response(await renderToReadableStream(await page)).text()).replaceAll("<!-- -->", "");
beforeEach(() => {
  vi.mocked(readSubscriptions).mockResolvedValue([subscription()]);
  vi.mocked(readStripeBilling).mockResolvedValue({ live: false, answer: { renewsAt: inDays(12), hasCard: true, invoices: [{ id: "in_1", date: 1_790_000_000, total: 5537, tax: 637, credited: 0, currency: "usd", status: "paid", pdf: null, hosted: null, payable: false, former: false }] } });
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
