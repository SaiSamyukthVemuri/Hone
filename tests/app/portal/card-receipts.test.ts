import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import { PortalDocuments } from "@/app/portal/PortalDocuments";
import { loadPortalPaymentReceipt } from "@/lib/portal/receipts";

const h = vi.hoisted(() => ({
  live: false, enabled: true, rows: [] as unknown[], error: null as unknown, rpc: vi.fn(), card: vi.fn(), issue: vi.fn(), identity: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => h.live }));
vi.mock("@/lib/billing/recorded-receipts-gate", () => ({ clientRecordedReceiptsEnabled: () => h.enabled }));
vi.mock("@/lib/portal/queries", () => ({ getPortalIdentity: h.identity }));
vi.mock("@/lib/billing/payment-receipt-view", () => ({ loadPortalReceipt: h.card }));
vi.mock("@/lib/billing/receipt-number-issue", () => ({ issueClientReceipts: h.issue }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({ rpc: async (...args: unknown[]) => { h.rpc(...args); return { data: h.rows, error: h.error }; } }),
}));

const id = (n: number) => `40000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const row = (n: number, over: Record<string, unknown>) => ({
  source: "charge_attempt", payment_id: id(n), method: "card", amount_cents: 11300, currency: "cad", paid_at: "2026-03-20T14:00:00Z", livemode: false, ...over,
});
const session = { studioId: "studio", clientId: "client" };
const render = async () => renderToStaticMarkup(await PortalDocuments({ kind: "receipts", timezone: "America/Toronto", ...session }));

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(h, { live: false, enabled: true, error: null });
  h.identity.mockResolvedValue({ studio: { name: "Studio" } });
  h.rows = [
    row(1, {}),
    row(2, { source: "visit_external_payment", method: "paid_e_transfer", amount_cents: 5000, livemode: null }),
    row(3, { source: "settlement", method: "waived", amount_cents: 0, livemode: null }),
    row(4, { livemode: true }),
  ];
});

it("lists every payment method once, scoped to the session, and hides the other Stripe mode's cards", async () => {
  const html = await render();
  expect(h.rpc).toHaveBeenCalledWith("list_client_payment_receipts", { p_studio_id: "studio", p_client_id: "client" });
  expect(html.match(/<li/g)).toHaveLength(3);
  expect(html).toContain("Card, $113.00 CAD");
  expect(html).toContain(`/portal/receipts/charge_attempt/${id(1)}/download`);
  expect(html, "that route answers 404 for a receipt").not.toContain("/portal/documents/");
  expect(html).toContain(`/portal/receipts/charge_attempt/${id(1)}`);
  expect(html).toContain("E-transfer, $50.00 CAD");
  expect(html).toContain(`/portal/receipts/visit_external_payment/${id(2)}/download`);
  expect(html).toContain("Fee waived, $0.00 CAD");
  expect(html).not.toContain(id(4));
});

it.each([[false, 1], [true, 4]])("while the operator switch is off lists only this mode's card receipts (live %s)", async (live, card) => {
  Object.assign(h, { live, enabled: false });
  const html = await render();
  expect(html.match(/<li/g)).toHaveLength(1);
  expect(html).toContain(id(card));
});

it("once the switch is on, live mode lists its own cards and every recorded payment", async () => {
  h.live = true;
  const html = await render();
  expect(html.match(/<li/g)).toHaveLength(3);
  for (const n of [2, 3, 4]) expect(html).toContain(id(n));
});

it("names a recorded payment plainly and dates it by the studio's calendar", async () => {
  h.rows = [row(5, { source: "settlement", method: "paid_other_external", livemode: null, paid_at: "2026-03-21T02:00:00Z" })];
  const html = await render();
  expect(html).toContain("Other, $113.00 CAD");
  expect(html).toContain("Mar 20, 2026");
  expect(html).not.toMatch(/external|UTC/);
});

it("says receipts are unavailable when the list cannot be read, never that there are none", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  h.error = { code: "57014" };
  const html = await render();
  expect(html).toContain("temporarily unavailable");
  expect(html).not.toContain("No receipts yet");
  log.mockRestore();
});

it("a card receipt goes through the one card loader; a recorded receipt is refused while the switch is off", async () => {
  h.card.mockResolvedValue({ ok: false, reason: "not_viewable" });
  expect(await loadPortalPaymentReceipt(session, "charge_attempt", id(1))).toEqual({ ok: false, reason: "not_found" });
  expect(h.card).toHaveBeenCalledWith(id(1));
  h.enabled = false;
  expect(await loadPortalPaymentReceipt(session, "settlement", id(3))).toEqual({ ok: false, reason: "switched_off" });
  expect(h.issue).not.toHaveBeenCalled();
});

it("refuses an archived client, an unknown source, a malformed id and another client's frozen receipt", async () => {
  h.identity.mockResolvedValueOnce(null);
  expect((await loadPortalPaymentReceipt(session, "settlement", id(3))).ok).toBe(false);
  expect((await loadPortalPaymentReceipt(session, "invoice", id(3))).ok).toBe(false);
  expect((await loadPortalPaymentReceipt(session, "settlement", "nope")).ok).toBe(false);
  expect(h.issue).not.toHaveBeenCalled();
  h.issue.mockResolvedValue(new Map([[`settlement:${id(3)}`, { number: "000001", state: "current", refunds: [], snapshot: { clientId: "someone-else" } }]]));
  expect(await loadPortalPaymentReceipt(session, "settlement", id(3))).toEqual({ ok: false, reason: "not_found" });
  expect(h.issue).toHaveBeenCalledWith("studio", "client", [{ source: "settlement", id: id(3) }]);
});
