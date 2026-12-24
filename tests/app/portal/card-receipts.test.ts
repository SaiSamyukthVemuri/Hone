import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { PortalDocuments } from "@/app/portal/PortalDocuments";

const { select, eq } = vi.hoisted(() => ({ select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis() }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from: () => ({
      select, eq, not: vi.fn().mockReturnThis(),
      order: async () => ({
        error: null,
        data: [null, "private-bill-id"].map((bill, i) => ({
          id: "attempt-" + i, currency: "CAD", charged_at: "2026-03-20T14:00:00Z",
          amount_cents: 4000, visit_bill_id: bill,
        })),
      }),
    }),
  }),
}));

it("offers only supported card PDFs while keeping split payments visible and scoped", async () => {
  const html = renderToStaticMarkup(await PortalDocuments({ kind: "receipts", studioId: "studio", clientId: "client" }));
  expect(html).toContain("/portal/documents/receipt/attempt-0");
  expect(html).not.toContain("/portal/documents/receipt/attempt-1");
  expect(html).toContain("PDF unavailable for this payment");
  expect(html).not.toContain("private-bill-id");
  expect(select).toHaveBeenCalledWith(expect.stringContaining("visit_bill_id"));
  for (const [field, value] of [["studio_id", "studio"], ["client_id", "client"], ["status", "succeeded"], ["stripe_livemode", false]]) {
    expect(eq).toHaveBeenCalledWith(field, value);
  }
});
