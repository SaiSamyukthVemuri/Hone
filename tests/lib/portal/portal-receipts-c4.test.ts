import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseReceiptSnapshot } from "@/lib/billing/receipt-snapshot";

// C4 (HON-142, Sam 17 Dec): the accepted Portal V6 surface, one section called "Receipts", fed by frozen
// receipts for every successfully recorded payment method. Cash, transfer and waiver receipts stay behind the operator
// switch (HONE_CLIENT_RECORDED_RECEIPTS_ENABLED). Synthetic data only.

const m = vi.hoisted(() => ({
  live: false,
  rpc: vi.fn(),
  from: vi.fn(),
  issue: vi.fn(),
  card: vi.fn(),
  session: vi.fn(),
  identity: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => m.live }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ rpc: m.rpc, from: m.from }) }));
vi.mock("@/lib/billing/receipt-number-issue", () => ({ issueClientReceipts: m.issue }));
vi.mock("@/lib/billing/payment-receipt-view", () => ({ loadPortalReceipt: m.card }));
vi.mock("@/lib/portal/session", () => ({ getCurrentPortalSession: m.session }));
vi.mock("@/lib/portal/queries", () => ({ getPortalIdentity: m.identity }));

const STUDIO = "11111111-1111-4111-8111-111111111111";
const CLIENT = "22222222-2222-4222-8222-222222222222";
const OTHER = "77777777-7777-4777-8777-777777777777";
const PAY = "33333333-3333-4333-8333-333333333333";
const session = { studioId: STUDIO, clientId: CLIENT };
const row = (source: string, method: string, amount: number, livemode: boolean | null = null, n = 1) => ({
  source, payment_id: `3333333${n}-3333-4333-8333-333333333333`, method, amount_cents: amount, currency: "cad",
  paid_at: `2026-12-0${n}T15:00:00Z`, livemode,
});
const snapshot = (over: Record<string, unknown> = {}) => parseReceiptSnapshot({
  v: "1", source: "settlement", method: "paid_cash", currency: "cad", amount_paid_cents: 9040, waived_cents: null,
  paid_at: "2026-12-01T15:00:00Z", tax_scope: "payment", bill: null, subtotal_cents: 8000, tax_cents: 1040, tax_date: "2026-12-01",
  tax_registration: null, tax_lines: [{ label: "hst", rate_milli_pct: 13000, tax_cents: 1040 }],
  appointment_id: "55555555-5555-4555-8555-555555555555", appointment_starts_at: "2026-12-01T14:00:00Z", service_name: "Laser, full legs",
  client_id: CLIENT, client_name: "Dana Client", client_preferred_name: null,
  studio: { name: "Willow Studio", legal_entity_name: null, address: null, postcare_contact_email: null, owner_email: null, timezone: "America/Toronto" },
  ...over,
})!;
const issued = (snap: ReturnType<typeof snapshot>, refunds: unknown[] = []) =>
  new Map([[`${snap.source}:${PAY}`, { number: "000007", snapshot: snap, state: "current", refunds }]]);
const rowsOf = (doc: { detailRows: ReadonlyArray<{ label: string; value: string }> }) =>
  Object.fromEntries(doc.detailRows.map((r) => [r.label, r.value]));

beforeEach(() => {
  vi.clearAllMocks();
  m.live = false;
  vi.stubEnv("HONE_CLIENT_RECORDED_RECEIPTS_ENABLED", "true");
  m.session.mockResolvedValue(session);
  m.identity.mockResolvedValue({ studio: { name: "Willow Studio" } });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("the portal receipt list", () => {
  it("lists every successfully recorded method, cards included, from the client's own receipt read", async () => {
    m.rpc.mockResolvedValue({ data: [
      row("charge_attempt", "card", 22500, false, 1), row("settlement", "paid_cash", 9040, null, 2),
      row("settlement", "paid_e_transfer", 5000, null, 3), row("visit_external_payment", "paid_other_external", 4000, null, 4),
    ], error: null });
    const { listPortalReceipts } = await import("@/lib/portal/receipts");
    const rows = await listPortalReceipts(session);
    expect(m.rpc).toHaveBeenCalledWith("list_client_payment_receipts", { p_studio_id: STUDIO, p_client_id: CLIENT });
    expect(rows?.map((r) => [r.source, r.title])).toEqual([
      ["charge_attempt", "Card, $225.00 CAD"], ["settlement", "Cash, $90.40 CAD"], ["settlement", "E-transfer, $50.00 CAD"], ["visit_external_payment", "Other, $40.00 CAD"],
    ]);
  });

  it("leaves out a card charged in the other Stripe mode", async () => {
    m.rpc.mockResolvedValue({ data: [row("charge_attempt", "card", 22500, true, 1)], error: null });
    const { listPortalReceipts } = await import("@/lib/portal/receipts");
    expect(await listPortalReceipts(session)).toEqual([]);
  });

  it("with the switch off, lists card receipts only and answers no direct link to a recorded one", async () => {
    vi.stubEnv("HONE_CLIENT_RECORDED_RECEIPTS_ENABLED", "");
    m.rpc.mockResolvedValue({ data: [row("charge_attempt", "card", 22500, false, 1), row("settlement", "paid_cash", 9040, null, 2)], error: null });
    m.issue.mockResolvedValue(issued(snapshot()));
    const { listPortalReceipts, loadPortalPaymentReceipt } = await import("@/lib/portal/receipts");
    expect((await listPortalReceipts(session))?.map((r) => r.source)).toEqual(["charge_attempt"]);
    expect(await loadPortalPaymentReceipt(session, "settlement", PAY)).toEqual({ ok: false, reason: "switched_off" });
    expect(m.issue).not.toHaveBeenCalled();
  });
});

describe("one portal receipt loader", () => {
  it("a card receipt goes through the frozen card path with the session's studio and client", async () => {
    m.card.mockResolvedValue({ ok: true, document: { detailRows: [] } });
    const { loadPortalPaymentReceipt } = await import("@/lib/portal/receipts");
    expect((await loadPortalPaymentReceipt(session, "charge_attempt", PAY)).ok).toBe(true);
    expect(m.card).toHaveBeenCalledWith(PAY);
  });

  it("a payment on a reduced taxed bill keeps its frozen amounts, and a later refund does not change them", async () => {
    const snap = snapshot({ source: "visit_external_payment", method: "paid_e_transfer", tax_scope: "visit_bill",
      bill: { id: "44444444-4444-4444-8444-444444444444", total_cents: 6780 }, amount_paid_cents: 6780, subtotal_cents: 6000, tax_cents: 780, tax_lines: [] });
    m.issue.mockResolvedValue(issued(snap, [{ id: OTHER, amountCents: 2000, reversedTaxCents: null, confirmedAt: "2026-12-05T15:00:00Z" }]));
    const { loadPortalPaymentReceipt } = await import("@/lib/portal/receipts");
    const result = await loadPortalPaymentReceipt(session, "visit_external_payment", PAY);
    if (!result.ok) throw new Error(result.reason);
    const r = rowsOf(result.document);
    expect(r["Amount paid"]).toBe("$67.80 CAD");
    expect(r["Total"]).toBe("$67.80 CAD");
    expect(r["Tax"]).toBe("$7.80 CAD");
    expect(r["Refunded"]).toBe("$20.00 CAD");
  });

  it("refuses another client's receipt", async () => {
    m.issue.mockResolvedValue(issued(snapshot({ client_id: OTHER })));
    const { loadPortalPaymentReceipt } = await import("@/lib/portal/receipts");
    expect(await loadPortalPaymentReceipt(session, "settlement", PAY)).toEqual({ ok: false, reason: "not_found" });
    expect(m.issue).toHaveBeenCalledWith(STUDIO, CLIENT, [{ source: "settlement", id: PAY }]);
  });
});

describe("the receipt download route", () => {
  const get = async (source = "settlement") => (await import("@/app/portal/receipts/[source]/[paymentId]/download/route"))
    .GET(new Request("https://example.test"), { params: Promise.resolve({ source, paymentId: PAY }) });

  it("reads nothing without a portal session", async () => {
    m.session.mockResolvedValue(null);
    expect((await get()).status).toBe(401);
    expect(m.issue).not.toHaveBeenCalled();
    expect(m.card).not.toHaveBeenCalled();
  });

  it("reads nothing when the session's client no longer resolves", async () => {
    m.identity.mockResolvedValue(null);
    expect((await get("settlement")).status).toBe(404);
    expect(m.issue).not.toHaveBeenCalled();
    expect(m.card).not.toHaveBeenCalled();
  });
});

describe("the V6 portal section", () => {
  it("is called Receipts and links each frozen receipt to its download", async () => {
    m.rpc.mockResolvedValue({ data: [row("charge_attempt", "card", 22500, false, 1), row("settlement", "paid_cash", 9040, null, 2)], error: null });
    const { PortalDocuments } = await import("@/app/portal/PortalDocuments");
    const html = renderToStaticMarkup(createElement("div", null, await PortalDocuments({ kind: "receipts", studioId: STUDIO, clientId: CLIENT, timezone: "America/Toronto" })));
    expect(html).toContain(">Receipts<");
    expect(html).not.toContain("Card receipts");
    expect(html).toContain(`/portal/receipts/charge_attempt/${row("", "", 0, null, 1).payment_id}/download`);
    expect(html).toContain(`/portal/receipts/settlement/${row("", "", 0, null, 2).payment_id}/download`);
    expect(html).toContain("Cash, $90.40 CAD");
    expect(m.from).not.toHaveBeenCalledWith("payment_charge_attempts");
  });

  it("says when there are no receipts yet", async () => {
    m.rpc.mockResolvedValue({ data: [], error: null });
    const { PortalDocuments } = await import("@/app/portal/PortalDocuments");
    const html = renderToStaticMarkup(createElement("div", null, await PortalDocuments({ kind: "receipts", studioId: STUDIO, clientId: CLIENT, timezone: "America/Toronto" })));
    expect(html).toContain("No receipts yet.");
  });
});
