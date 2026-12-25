import { expect, it, vi } from "vitest";

const load = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("NOT_FOUND"); } }));
vi.mock("@/lib/supabase/queries", () => ({ requirePractitionerWithStudio: async () => ({ practitioner: { role: "owner" }, studio: { id: "studio-1" } }) }));
vi.mock("@/lib/billing/payment-receipt-view", () => ({ loadPaymentReceiptView: load }));
vi.mock("@/components/payment/receipt-document-view", () => ({ ReceiptDocumentView: () => null }));
import PaymentReceiptPage from "@/app/(app)/clients/[id]/receipts/[attemptId]/page";

const id = "00000000-0000-4000-8000-000000000001";

it("the owner's receipt page asks for refunds, so the page and its PDF say the same", async () => {
  load.mockResolvedValue({ ok: true, document: {} });
  await PaymentReceiptPage({ params: Promise.resolve({ id, attemptId: id }) });
  expect(load).toHaveBeenCalledWith(expect.objectContaining({ studioId: "studio-1", clientId: id, attemptId: id, includeRefunds: true }));
});
