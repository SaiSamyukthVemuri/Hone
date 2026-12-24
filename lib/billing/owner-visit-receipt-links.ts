import "server-only";

import { loadOwnerCardReceipts } from "@/lib/billing/owner-card-receipts";
import { loadOwnerRecordedPaymentReceipts } from "@/lib/billing/owner-recorded-payment-receipts";
import { formatReceiptAmount } from "@/lib/billing/receipt-document";
import { receiptViewHref, recordedPaymentReceiptViewHref } from "@/lib/billing/receipt-view-href";
import { SETTLEMENT_ACTION_LABEL } from "@/lib/billing/settlement-types";
import { chunkIds } from "@/lib/dashboard/in-chunks";

export type VisitReceiptLink = { key: string; label: string; href: string };
export type VisitReceiptLinks = ReadonlyMap<string, readonly VisitReceiptLink[]>;

const CHUNK = 100;

// Constraint: null when any read fails, so no row shows a partial set of receipts.
export async function loadOwnerVisitReceiptLinks(scope: {
  viewer: { role: string | null };
  studioId: string;
  clientId: string;
  studioTimezone: string;
  appointmentIds: readonly string[];
}): Promise<VisitReceiptLinks | null> {
  if (scope.viewer.role !== "owner") return null;
  const ids = [...new Set(scope.appointmentIds)];
  const links = new Map<string, VisitReceiptLink[]>();
  if (ids.length === 0) return links;
  const add = (appointmentId: string | null, link: VisitReceiptLink) => {
    if (!appointmentId) return;
    links.set(appointmentId, [...(links.get(appointmentId) ?? []), link]);
  };
  for (const chunk of chunkIds(ids, CHUNK)) {
    const criteria = { ...scope, appointmentIds: chunk, period: { kind: "history" } as const };
    const [cards, recorded] = await Promise.all([loadOwnerCardReceipts(criteria), loadOwnerRecordedPaymentReceipts(criteria)]);
    if (!cards.ok || !recorded.ok) return null;
    for (const row of cards.rows) {
      add(row.appointment_id, {
        key: `attempt:${row.id}`,
        label: `Card receipt, ${formatReceiptAmount(row.amount_cents, row.currency)}`,
        href: receiptViewHref(scope.clientId, row.id),
      });
    }
    for (const row of recorded.rows) {
      add(row.appointmentId, {
        key: `${row.source}:${row.id}`,
        label: row.method === "waived"
          ? "Fee waiver confirmation"
          : `${SETTLEMENT_ACTION_LABEL[row.method]} receipt, ${formatReceiptAmount(row.amountCents, row.currency)}`,
        href: recordedPaymentReceiptViewHref(scope.clientId, row),
      });
    }
  }
  return links;
}
