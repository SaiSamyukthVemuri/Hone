import "server-only";

import { loadPortalReceipt } from "@/lib/billing/payment-receipt-view";
import { formatReceiptAmount, type ReceiptDocument } from "@/lib/billing/receipt-document";
import { receiptReferenceKey, type ReceiptReference, type ReceiptSource } from "@/lib/billing/receipt-number";
import { issueClientReceipts } from "@/lib/billing/receipt-number-issue";
import { frozenIdentity, frozenRecordedPayment, withFrozenFacts } from "@/lib/billing/receipt-snapshot";
import { buildRecordedPaymentReceiptDocument } from "@/lib/billing/recorded-payment-receipt";
import { isReceiptRouteId } from "@/lib/billing/receipt-view-href";
import { SETTLEMENT_ACTION_LABEL, type SettlementMethod } from "@/lib/billing/settlement-types";
import { dbErrorCode } from "@/lib/logging/error-class";
import { getPortalIdentity } from "@/lib/portal/queries";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { createAdminClient } from "@/lib/supabase/admin-server";

export type PortalReceiptSession = { studioId: string; clientId: string };
export type PortalReceiptRow = ReceiptReference & { title: string; paidAt: string };
export type PortalReceiptResult =
  | { ok: true; document: ReceiptDocument }
  | { ok: false; reason: "not_found" | "not_live" };

type ListRow = { source: ReceiptSource; payment_id: string; method: string; amount_cents: number; currency: string; paid_at: string; livemode: boolean | null };

export const portalReceiptHref = ({ source, id }: ReceiptReference) => `/portal/receipts/${source}/${id}`;
export const portalReceiptDownloadHref = (reference: ReceiptReference) =>
  reference.source === "charge_attempt" ? `/portal/documents/receipt/${reference.id}` : `${portalReceiptHref(reference)}/download`;

// Security: the studio and client come only from the portal session; SQL lists only that client's payments.
export async function listPortalReceipts(session: PortalReceiptSession): Promise<PortalReceiptRow[] | null> {
  const { data, error } = await createAdminClient().rpc("list_client_payment_receipts", {
    p_studio_id: session.studioId, p_client_id: session.clientId,
  });
  if (error) {
    console.error(JSON.stringify({ event: "portal_receipts_read_failed", code: dbErrorCode(error) }));
    return null;
  }
  const live = inferStripeLivemode();
  return ((data ?? []) as ListRow[])
    // Constraint: live wording for non-card receipts awaits Sam's sign-off, so live lists cards only.
    .filter((row) => (row.source === "charge_attempt" ? row.livemode === live : !live))
    .map((row) => ({
      source: row.source, id: row.payment_id, paidAt: row.paid_at,
      title: `${row.source === "charge_attempt" ? "Card" : SETTLEMENT_ACTION_LABEL[row.method as SettlementMethod]}, ${formatReceiptAmount(row.amount_cents, row.currency)}`,
    }));
}

export async function loadPortalPaymentReceipt(session: PortalReceiptSession, source: string, paymentId: string): Promise<PortalReceiptResult> {
  if (!isReceiptRouteId(paymentId)) return { ok: false, reason: "not_found" };
  const id = paymentId.toLowerCase();
  if (source === "charge_attempt") {
    const card = await loadPortalReceipt(id);
    return card.ok ? card : { ok: false, reason: "not_found" };
  }
  if (source !== "visit_external_payment" && source !== "settlement") return { ok: false, reason: "not_found" };
  if (inferStripeLivemode()) return { ok: false, reason: "not_live" };
  if (!(await getPortalIdentity(session.studioId, session.clientId))) return { ok: false, reason: "not_found" };
  const reference = { source, id } as const;
  const issued = (await issueClientReceipts(session.studioId, session.clientId, [reference]))?.get(receiptReferenceKey(reference));
  if (!issued?.snapshot || issued.snapshot.clientId !== session.clientId) return { ok: false, reason: "not_found" };
  const refunds = issued.refunds ?? [];
  const details = frozenRecordedPayment(reference, issued.snapshot, {
    refunds, refundedCents: refunds.reduce((sum, refund) => sum + refund.amountCents, 0),
  });
  const document = buildRecordedPaymentReceiptDocument(details, frozenIdentity(issued.snapshot), issued.number);
  return { ok: true, document: withFrozenFacts(document, issued.snapshot, issued.state) };
}
