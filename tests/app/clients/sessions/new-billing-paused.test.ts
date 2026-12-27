import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const runtime = vi.hoisted(() => ({
  role: "owner" as string,
  billing: null as null | { status: string; canceled_at: string | null },
  billingError: false,
  readOwnerBilling: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => { throw new Error(`REDIRECT:${url}`); },
  notFound: () => { throw new Error("NOT_FOUND"); },
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({ practitioner: { id: "practitioner", role: runtime.role }, studio: { id: "studio", timezone: "UTC" } }),
}));
vi.mock("@/lib/sessions/new-session-context", () => ({
  getNewSessionContext: async () => ({ linked: [], client: { id: "client", name: "Client" }, sessions: [] }),
}));
vi.mock("@/lib/sessions/last-treatment-loader", () => ({
  loadLastChartedTreatment: async () => ({ treatment: null, unavailable: false }),
}));
vi.mock("@/lib/subscriptions/owner-billing", () => ({ readOwnerBilling: runtime.readOwnerBilling }));

import NewSessionPage from "@/app/(app)/clients/[id]/sessions/new/page";

const OWNER_UNPAID = "New bookings and chart entries are paused until your Hone subscription is paid. Open Settings, Subscription to pay.";
const OWNER_CANCELED =
  "New bookings and chart entries are paused because your Hone subscription was canceled. Open Settings, Subscription to restart it.";
const STAFF = "Hone can&#x27;t add new records right now. Please ask the studio owner.";

async function render(searchParams: Record<string, string> = { refused: "billing_paused" }) {
  return renderToStaticMarkup(await NewSessionPage({ params: Promise.resolve({ id: "client" }), searchParams: Promise.resolve(searchParams) }));
}

beforeEach(() => {
  vi.clearAllMocks();
  runtime.role = "owner";
  runtime.billing = null;
  runtime.billingError = false;
  runtime.readOwnerBilling.mockImplementation(async () => ({ billing: runtime.billing, error: runtime.billingError }));
});

describe("the chart page after a start refused by the billing pause", () => {
  it("tells an owner whose payment failed to pay, with a link to Settings, Subscription", async () => {
    runtime.billing = { status: "paused", canceled_at: null };
    const html = await render();
    expect(html).toContain(OWNER_UNPAID);
    expect(html).toContain('href="/settings/subscription"');
    expect(html).not.toContain(STAFF);
    expect(runtime.readOwnerBilling).toHaveBeenCalledWith("studio");
  });

  it("tells an owner whose subscription was canceled to restart it, never to pay", async () => {
    runtime.billing = { status: "canceled", canceled_at: "2026-12-01T00:00:00.000Z" };
    const html = await render();
    expect(html).toContain(OWNER_CANCELED);
    expect(html).toContain('href="/settings/subscription"');
    expect(html).not.toContain(OWNER_UNPAID);
  });

  it.each([
    ["the billing read fails", null, true],
    ["the billing read returns nothing", null, false],
  ])("falls back to the owner's pay wording when %s", async (_label, billing, error) => {
    runtime.billing = billing;
    runtime.billingError = error;
    const html = await render();
    expect(html).toContain(OWNER_UNPAID);
    expect(html).toContain('href="/settings/subscription"');
  });

  it.each(["practitioner", "receptionist"])("gives a %s the neutral staff wording, no billing link and no billing read", async (role) => {
    runtime.role = role;
    runtime.billing = { status: "canceled", canceled_at: "2026-12-01T00:00:00.000Z" };
    const html = await render({ refused: "billing_paused", role: "owner", reason: "canceled" });
    expect(html).toContain(STAFF);
    expect(html).not.toContain("/settings/subscription");
    expect(html).not.toMatch(/subscription|payment|paid|cancel/i);
    expect(runtime.readOwnerBilling).not.toHaveBeenCalled();
  });

  it("reads no billing state when the page shows no billing pause", async () => {
    const html = await render({});
    expect(html).not.toContain(OWNER_UNPAID);
    expect(runtime.readOwnerBilling).not.toHaveBeenCalled();
  });
});
