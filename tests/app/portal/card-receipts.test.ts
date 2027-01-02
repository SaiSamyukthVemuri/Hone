import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { PortalDocuments } from "@/app/portal/PortalDocuments";

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ rpc }) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));

function receipt(payment_id: string, currency: string, paid_at = "2026-03-20T14:00:00Z") {
  return { source: "charge_attempt", payment_id, method: "card", currency, paid_at, amount_cents: 12345 };
}

async function renderReceipts(data: unknown[]) {
  rpc.mockResolvedValueOnce({ data, error: null });
  return renderToStaticMarkup(await PortalDocuments({ kind: "receipts", studioId: "studio", clientId: "client" }));
}

afterEach(() => vi.unstubAllEnvs());

it("asks for this client's card receipts only while recorded receipts are off", async () => {
  const html = await renderReceipts([receipt("attempt-0", "cad")]);
  expect(html).toContain('href="/portal/documents/receipt/attempt-0"');
  expect(html).toContain("Card receipts");
  expect(rpc).toHaveBeenLastCalledWith("list_client_payment_receipts", { p_studio_id: "studio", p_client_id: "client", p_livemode: false, p_include_recorded: false });
});

it("names each method and links cash, e-transfer and waived fees once switched on", async () => {
  vi.stubEnv("HONE_CLIENT_RECORDED_RECEIPTS_ENABLED", "true");
  const html = await renderReceipts([receipt("a", "cad"), { ...receipt("b", "cad"), source: "settlement", method: "waived" }, { ...receipt("c", "cad"), source: "visit_external_payment", method: "paid_cash" }]);
  expect(rpc).toHaveBeenLastCalledWith("list_client_payment_receipts", expect.objectContaining({ p_include_recorded: true }));
  expect(html).not.toContain("Card receipts");
  for (const part of ["Card, CAD", "Fee waiver, CAD", "Cash, CAD", "/portal/documents/receipt/b?source=settlement", "/portal/documents/receipt/c?source=visit_external_payment"]) expect(html).toContain(part);
});

it("keeps each receipt's currency, precision and UTC day in the ordered download labels", async () => {
  const html = await renderReceipts([
    receipt("first", "cad", "2026-03-20T23:10:00-07:00"),
    receipt("second", "JPY"),
    receipt("third", "KWD"),
    receipt("last", "cad", "invalid"),
  ]);
  expect(Array.from(html.matchAll(/aria-label="([^"]+)"/g), match => match[1])).toEqual([
    "Download CAD\u00a0123.45 from Mar 21, 2026 as PDF",
    "Download JPY\u00a0123 from Mar 20, 2026 as PDF",
    "Download KWD\u00a0123.450 from Mar 20, 2026 as PDF",
    "Download CAD\u00a0123.45 from Invalid Date as PDF",
  ]);
  expect(html).toContain("Mar 21, 2026 UTC");
  expect(html).toContain("Invalid Date UTC");
});

it("shows the unavailable state without a partial list when a later currency is invalid", async () => {
  const html = await renderReceipts([receipt("first", "cad"), receipt("last", "bad_currency")]);
  expect(html).toContain("Documents are temporarily unavailable");
  expect(html).not.toContain("Download PDF");
});
