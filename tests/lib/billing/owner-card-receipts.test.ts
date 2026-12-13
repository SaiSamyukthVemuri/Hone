import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createClient: vi.fn(), from: vi.fn(), select: vi.fn(), eq: vi.fn(),
  not: vi.fn(), neq: vi.fn(), order: vi.fn(), limit: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.createClient }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => true }));

import { OwnerCardReceipts } from "@/components/payment/owner-card-receipts";
import { loadOwnerCardReceipts } from "@/lib/billing/owner-card-receipts";

const studioId = "10000000-0000-4000-8000-000000000001";
const clientId = "20000000-0000-4000-8000-000000000002";
const attemptId = "30000000-0000-4000-8000-000000000003";
const owner = { viewer: { role: "owner" }, studioId, clientId };
const chargedAt = "2026-12-13T01:00:00.000Z";

beforeEach(() => {
  vi.resetAllMocks();
  const query = { select: mocks.select, eq: mocks.eq, not: mocks.not, neq: mocks.neq, order: mocks.order, limit: mocks.limit };
  mocks.createClient.mockResolvedValue({ from: mocks.from });
  mocks.from.mockReturnValue(query);
  for (const step of [mocks.select, mocks.eq, mocks.not, mocks.neq, mocks.order]) step.mockReturnValue(query);
  mocks.limit.mockResolvedValue({ data: [], error: null });
});

describe("owner card receipt list", () => {
  it("refuses practitioners and malformed scope before opening a database session", async () => {
    const staff = { ...owner, viewer: { role: "practitioner" } };
    expect(await loadOwnerCardReceipts(staff)).toBeNull();
    expect(await OwnerCardReceipts({ ...staff, studioTimezone: "UTC" })).toBeNull();
    expect(await loadOwnerCardReceipts({ ...owner, clientId: "invalid" })).toBeNull();
    expect(mocks.createClient).not.toHaveBeenCalled();
  });

  it("requests only the newest 10 eligible charges scoped to the studio and client", async () => {
    expect(await loadOwnerCardReceipts(owner)).toEqual([]);
    expect(mocks.from).toHaveBeenCalledWith("payment_charge_attempts");
    expect(mocks.select).toHaveBeenCalledWith("id, charge_reason, amount_cents, currency, charged_at");
    expect(mocks.eq.mock.calls).toEqual([
      ["studio_id", studioId], ["client_id", clientId], ["status", "succeeded"], ["stripe_livemode", true],
    ]);
    expect(mocks.not.mock.calls).toEqual([
      ["stripe_payment_intent_id", "is", null], ["charged_at", "is", null],
    ]);
    expect(mocks.neq).toHaveBeenCalledWith("stripe_payment_intent_id", "");
    expect(mocks.order.mock.calls).toEqual([
      ["charged_at", { ascending: false }], ["id", { ascending: false }],
    ]);
    expect(mocks.limit).toHaveBeenCalledWith(10);
  });

  it("renders the original amount, charged date in the studio timezone, and a scoped download", async () => {
    mocks.limit.mockResolvedValue({
      data: [{ id: attemptId, charge_reason: "session_payment", amount_cents: 6500, currency: "cad", charged_at: chargedAt }],
      error: null,
    });
    const markup = renderToStaticMarkup(await OwnerCardReceipts({ ...owner, studioTimezone: "America/Toronto" }));
    expect(markup).toContain("Original card payments");
    expect(markup).toContain(`dateTime="${chargedAt}">Dec 12, 2026</time> · $65.00 CAD`);
    expect(markup).toContain(`href="/clients/${clientId}/receipts/${attemptId}/download?page_studio=${studioId}"`);
    expect(markup).toContain("Download PDF for Session payment, $65.00 CAD, Dec 12, 2026");
    expect(markup).toContain(`action="/clients/${clientId}/receipts/download?page_studio=${studioId}"`);
    expect(markup).toContain("Download selected receipts");
  });

  it("distinguishes no receipts from an unavailable read", async () => {
    const props = { ...owner, studioTimezone: "UTC" };
    expect(renderToStaticMarkup(await OwnerCardReceipts(props))).toContain("No card receipts yet.");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      mocks.limit.mockResolvedValue({ data: null, error: { code: "PGRST000" } });
      const markup = renderToStaticMarkup(await OwnerCardReceipts(props));
      expect(markup).toContain("Receipts are temporarily unavailable.");
      expect(markup).not.toContain("Download PDF");
    } finally {
      log.mockRestore();
    }
  });
});
