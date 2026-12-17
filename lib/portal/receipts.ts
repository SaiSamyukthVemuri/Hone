import "server-only";

import { loadPortalCardReceiptView } from "@/lib/billing/payment-receipt-view";
import { formatReceiptAmount, type ReceiptDocument } from "@/lib/billing/receipt-document";
import { receiptReferenceKey, type ReceiptReference, type ReceiptSource } from "@/lib/billing/receipt-number";
import { issueClientReceipts } from "@/lib/billing/receipt-number-issue";
import { frozenIdentity, frozenRecordedPayment, withFrozenFacts } from "@/lib/billing/receipt-snapshot";
import { buildRecordedPaymentReceiptDocument } from "@/lib/billing/recorded-payment-receipt";
import { isReceiptRouteId } from "@/lib/billing/receipt-view-href";
import { SETTLEMENT_ACTION_LABEL, type SettlementMethod } from "@/lib/billing/settlement-types";
import { dbErrorCode } from "@/lib/logging/error-class";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { createAdminClient } from "@/lib/supabase/admin-server";

export type PortalReceiptSession = { studioId: string; clientId: string };
export type PortalReceiptRow = ReceiptReference & { label: string; amount: string; paidAt: string };
export type PortalReceiptResult =
  | { ok: true; document: ReceiptDocument }
  | { ok: false; reason: "not_found" | "not_live" | "read_failed" };


function readFailed(event: string, error: unknown) {
  console.error(JSON.stringify({ event, code: dbErrorCode(error) }));
  return null;
}

type ListRow = { source: ReceiptSource; payment_id: string; method: string; amount_cents: number; currency: string; paid_at: string; livemode: boolean | null };

// Security: the studio and client come only from the portal session; SQL lists only that client's payments.
export async function listPortalReceipts(session: PortalReceiptSession): Promise<PortalReceiptRow[] | null> {
  const { data, error } = await createAdminClient().rpc("list_client_payment_receipts", {
    p_studio_id: session.studioId, p_client_id: session.clientId,
  });
  if (error) return readFailed("portal_receipts_read_failed", error);
  const live = inferStripeLivemode();
  const rows: PortalReceiptRow[] = [];
  for (const row of (data ?? []) as ListRow[]) {
    if (row.source === "charge_attempt") {
      if (row.livemode !== live) continue;
    } else if (live) {
      // Constraint: live non-card receipt wording awaits Sam's sign-off, so live mode lists card receipts only.
      continue;
    }
    rows.push({
      source: row.source, id: row.payment_id,
      label: row.method === "card" ? "Card" : SETTLEMENT_ACTION_LABEL[row.method as SettlementMethod],
      amount: formatReceiptAmount(row.amount_cents, row.currency), paidAt: row.paid_at,
    });
  }
  return rows;
}

export async function loadPortalReceipt(session: PortalReceiptSession, source: string, paymentId: string): Promise<PortalReceiptResult> {
  if (!isReceiptRouteId(paymentId) || !["charge_attempt", "visit_external_payment", "settlement"].includes(source)) {
    return { ok: false, reason: "not_found" };
  }
  const reference = { source: source as ReceiptSource, id: paymentId.toLowerCase() };
  if (reference.source === "charge_attempt") {
    const card = await loadPortalCardReceiptView(session, reference.id);
    if (card.ok) return { ok: true, document: card.document };
    return { ok: false, reason: "not_found" };
  }
  if (inferStripeLivemode()) return { ok: false, reason: "not_live" };
  const issued = (await issueClientReceipts(session.studioId, session.clientId, [reference]))?.get(receiptReferenceKey(reference));
  if (!issued?.snapshot || issued.snapshot.clientId !== session.clientId) return { ok: false, reason: "not_found" };
  const refunds = issued.refunds ?? [];
  const recorded = { source: reference.source, id: reference.id } as const;
  const details = frozenRecordedPayment(recorded, issued.snapshot, {
    refunds, refundedCents: refunds.reduce((sum, refund) => sum + refund.amountCents, 0),
  });
  const document = buildRecordedPaymentReceiptDocument(details, frozenIdentity(issued.snapshot), issued.number);
  return { ok: true, document: withFrozenFacts(document, issued.snapshot, issued.state) };
}
