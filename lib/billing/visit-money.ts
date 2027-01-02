import type { VisitLedger } from "@/lib/billing/visit-payments-core";

export const MONEY_LABELS = { collected: "Collected", refunded: "Refunded", net: "Net" } as const;
export const STATEMENT_MONEY_LABELS = { collected: "Gross collected", refunded: "Refunds", net: "Net collected" } as const;
export const REFUND_PENDING_LABEL = "Refund pending";
export const BALANCE_DUE_LABEL = "Balance due";
export const REFUND_STATUS_LABELS = { partial: "Partially refunded", full: "Fully refunded" } as const;
export const NET_NOT_FINAL_PENDING = "Not counted in Refunded or Net until Stripe confirms it.";
export const STATEMENT_NET_NOT_FINAL_PENDING = "Not counted in Refunds or Net collected until Stripe confirms it.";
export const NET_NOT_FINAL_REVIEW = "A refund made in your Stripe dashboard is waiting for you to confirm it, so Net may change.";
export const NET_NOT_FINAL_PAYMENT = "A payment or refund is still being confirmed, so Net may change.";

export type VisitMoneySummary = {
  collectedCents: number;
  refundedCents: number;
  netCents: number;
  refundPendingCents: number;
  waitingCents: number;
  cardPendingCents: number;
  reviewOpen: boolean;
  final: boolean;
};

export function visitMoneySummary(ledger: VisitLedger): VisitMoneySummary {
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  const real = (x: { test?: boolean }) => x.test !== true;
  const collectedCents = sum(ledger.externals.filter((e) => e.state === "confirmed").map((e) => e.amountCents))
    + sum(ledger.cards.filter((c) => c.status === "succeeded" && real(c)).map((c) => c.amountCents));
  const refundedCents = sum(ledger.refunds.filter((r) => r.status === "succeeded" && real(r)).map((r) => r.amountCents));
  const refundPendingCents = sum(ledger.refunds.filter((r) => r.status === "pending_stripe" && real(r)).map((r) => r.amountCents))
    + sum((ledger.reviews ?? []).map((rv) => rv.amountCents));
  const waitingCents = sum(ledger.externals.filter((e) => e.state === "pending_confirmation").map((e) => e.amountCents));
  const cardPendingCents = sum(ledger.cards.filter((c) => c.status === "pending_stripe" && real(c)).map((c) => c.amountCents));
  const reviewOpen = ledger.reviewOpen === true || (ledger.reviews ?? []).length > 0;
  return {
    collectedCents, refundedCents, netCents: collectedCents - refundedCents,
    refundPendingCents, waitingCents, cardPendingCents, reviewOpen,
    final: refundPendingCents === 0 && cardPendingCents === 0 && !reviewOpen,
  };
}

export function statementMoneySummary(totals: { paidCents: number; refundedCents: number }, partialRefundedCents: number, awaitingVisits: number, refundPendingCents = 0): VisitMoneySummary {
  const collectedCents = totals.paidCents + totals.refundedCents - partialRefundedCents;
  const refundedCents = totals.refundedCents;
  return {
    collectedCents, refundedCents, netCents: collectedCents - refundedCents,
    refundPendingCents, waitingCents: 0, cardPendingCents: 0, reviewOpen: false,
    final: awaitingVisits === 0 && refundPendingCents === 0,
  };
}

export type MoneyRow = { key: "collected" | "refunded" | "net" | "refund_pending" | "waiting"; label: string; cents: number; note: string | null };

export function moneyRows(m: VisitMoneySummary, opts: { statement?: boolean } = {}): { rows: MoneyRow[]; notFinalNote: string | null } {
  const labels = opts.statement ? STATEMENT_MONEY_LABELS : MONEY_LABELS;
  const pendingNote = opts.statement ? STATEMENT_NET_NOT_FINAL_PENDING : NET_NOT_FINAL_PENDING;
  const rows: MoneyRow[] = [
    { key: "collected", label: labels.collected, cents: m.collectedCents, note: null },
    { key: "refunded", label: labels.refunded, cents: m.refundedCents, note: null },
    { key: "net", label: labels.net, cents: m.netCents, note: null },
  ];
  if (m.refundPendingCents > 0) rows.push({ key: "refund_pending", label: REFUND_PENDING_LABEL, cents: m.refundPendingCents, note: pendingNote });
  if (m.waitingCents > 0 && !opts.statement) rows.push({ key: "waiting", label: "Waiting for confirmation", cents: m.waitingCents, note: null });
  const notFinalNote = m.final ? null : m.reviewOpen ? NET_NOT_FINAL_REVIEW : m.refundPendingCents > 0 ? pendingNote : NET_NOT_FINAL_PAYMENT;
  return { rows, notFinalNote };
}

export function refundStatusLabel(m: Pick<VisitMoneySummary, "collectedCents" | "refundedCents">): string | null {
  if (m.refundedCents <= 0) return null;
  return m.collectedCents > 0 && m.refundedCents >= m.collectedCents ? REFUND_STATUS_LABELS.full : REFUND_STATUS_LABELS.partial;
}
