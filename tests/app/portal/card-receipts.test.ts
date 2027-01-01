import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { PortalDocuments } from "@/app/portal/PortalDocuments";

const { select, eq, order } = vi.hoisted(() => ({
  select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), order: vi.fn(),
}));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from: () => ({ select, eq, not: vi.fn().mockReturnThis(), order }),
  }),
}));

function receipt(id: string, currency: string, charged_at = "2026-03-20T14:00:00Z") {
  return { id, currency, charged_at, amount_cents: 12345, visit_bill_id: null };
}

async function renderReceipts(data: unknown[]) {
  order.mockResolvedValueOnce({ data, error: null });
  return renderToStaticMarkup(await PortalDocuments({ kind: "receipts", studioId: "studio", clientId: "client" }));
}

it("offers only supported card PDFs while keeping split payments visible and scoped", async () => {
  const html = await renderReceipts([
    receipt("attempt-0", "cad"),
    { ...receipt("attempt-1", "cad"), visit_bill_id: "private-bill-id" },
  ]);
  expect(html).toContain("/portal/documents/receipt/attempt-0");
  expect(html).not.toContain("/portal/documents/receipt/attempt-1");
  expect(html).toContain("PDF unavailable for this payment");
  expect(html).not.toContain("private-bill-id");
  expect(select).toHaveBeenCalledWith(expect.stringContaining("visit_bill_id"));
  for (const [field, value] of [["studio_id", "studio"], ["client_id", "client"], ["status", "succeeded"], ["stripe_livemode", false]]) {
    expect(eq).toHaveBeenCalledWith(field, value);
  }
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
