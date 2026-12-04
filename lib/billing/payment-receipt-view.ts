import "server-only";
import type { ReceiptDocument } from "@/lib/billing/receipt-document";

// HON-140 (stub, red commit). Viewing a card payment's receipt inside Hone,
// with no email. The implementation follows in the next commit.

export type PaymentReceiptViewer = { role: string | null };

export type PaymentReceiptViewResult =
  | { ok: true; document: ReceiptDocument }
  | { ok: false; reason: "not_authorized" | "not_found" | "not_viewable" };

export async function loadPaymentReceiptView(args: {
  viewer: PaymentReceiptViewer;
  studioId: string;
  clientId: string;
  attemptId: string;
  legalNameReader?: (clientId: string) => Promise<string | null>;
}): Promise<PaymentReceiptViewResult> {
  void args;
  return { ok: false, reason: "not_found" };
}
