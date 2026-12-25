import { INSURANCE_UNREADABLE_ERROR, OVER_CLIENT_PART_ERROR } from "@/lib/insurance/visit-insurance";
import { formatMoney } from "@/lib/billing/payment-jurisdiction";
import { partPaid, type PartPaid } from "@/lib/billing/part-paid";
import type { RecordedTax } from "@/lib/billing/tax/recorded-sale-tax";
import type { BillTax } from "@/lib/billing/tax/refund-breakdown";
import { TAX_REDUCTION_UNSUPPORTED_MESSAGE, TAX_TIMEZONE_MISSING_MESSAGE, TAX_UNAVAILABLE_MESSAGE } from "@/lib/billing/tax/refusal-messages";
import { REFUND_REVIEW_HEADING } from "@/lib/payments/payment-summary-presenter";
import { SESSION_PAYMENT_AMOUNT_CEILING_CENTS } from "@/lib/billing/session-payment-types";

export type VisitCurrency = "cad" | "usd";
export type ExternalMethod = "paid_cash" | "paid_e_transfer" | "paid_other_external";

export function parseDollarsToCents(raw: unknown, maxCents = SESSION_PAYMENT_AMOUNT_CEILING_CENTS): number | null {
  if (typeof raw !== "string") return null;
  const m = /^(\d{1,6})(?:\.(\d{1,2}))?$/.exec(raw.trim());
  if (!m) return null;
  const cents = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0") || 0);
  return cents >= 1 && cents <= maxCents ? cents : null;
}

export type LedgerBill = {
  id: string; totalCents: number; currency: VisitCurrency; referenceFeeCents: number | null; feeAdjustmentReason: string | null; createdAt: string;
  tax?: BillTax | null;
  opening?: LedgerOpening;
  // Constraint: no bill is stored yet; the first later payment makes it, so looking changes nothing.
  unsaved?: true;
};
export type LedgerOpening = { id: string; method: ExternalMethod; amountCents: number; at: string; taxCents: number; corrected?: CorrectedRecord[] };
// Constraint: a corrected record stays in the history and counts in no total.
export type CorrectedRecord = { id: string; method: ExternalMethod; amountCents: number; at: string; reason: string };
export type LedgerCard = {
  kind: "card"; id: string; amountCents: number; status: "ready" | "pending_stripe" | "succeeded" | "failed" | string; at: string;
  platformFeeCents: number | null;
  receiptSent?: boolean;
  test?: boolean;
  expired?: boolean;
};
export type LedgerExternal = {
  kind: "external"; id: string; method: ExternalMethod; amountCents: number; state: "confirmed" | "pending_confirmation" | "voided"; at: string; note: string | null; insurer?: boolean;
  correctedReason?: string;
};
export type LedgerRefund = {
  id: string; amountCents: number; kind: "price_reduction" | "payment_reversal"; status: "pending_stripe" | "succeeded" | "failed";
  attemptId: string | null; externalPaymentId: string | null; reason: string; at: string; platformFeeReturnedCents: number | null;
  observed?: boolean;
  test?: boolean;
  reviewed?: RefundReviewMark;
};
export type RefundReviewMark = { by: string; on: string };
export const refundReviewedLabel = (m: RefundReviewMark) => `Refund reviewed by ${m.by} on ${m.on}`;
export type LedgerReview = { id: string; amountCents: number; settled: boolean };
export const OBSERVED_REFUND_LABEL = "Refunded in the Stripe dashboard";
export type EarlierCardPayment = { id: string; amountCents: number; chargedAt: string; refundStatus: string | null; refundAmountCents: number | null; refundedAt: string | null; test?: boolean };
export type VisitLedger = { studioLive?: boolean; cardAssumesLive?: boolean; bill: LedgerBill | null; cards: LedgerCard[]; externals: LedgerExternal[]; refunds: LedgerRefund[]; reviewOpen?: boolean; reviews?: LedgerReview[]; earlier?: EarlierCardPayment[] };
export const EARLIER_CARD_LABEL = "Earlier card payment (outside this bill)";
export const EARLIER_REFUND_LABEL = "Earlier card payment refunded (outside this bill)";

export function aggregateRefundGaps(
  attempt: { id: string; amountCents: number; refundStatus: string | null; refundAmountCents: number | null },
  itemisedSucceededCents: number, itemisedPendingCents: number,
): { succeededGapCents: number; pendingGapCents: number } {
  const aggregate = Math.min(attempt.amountCents, attempt.refundAmountCents ?? attempt.amountCents);
  if (attempt.refundStatus === "succeeded") return { succeededGapCents: Math.max(0, aggregate - itemisedSucceededCents), pendingGapCents: 0 };
  if (attempt.refundStatus === "pending_stripe") return { succeededGapCents: 0, pendingGapCents: Math.max(0, aggregate - itemisedPendingCents) };
  return { succeededGapCents: 0, pendingGapCents: 0 };
}

export type VisitBalance = {
  totalCents: number; confirmedCents: number; pendingCents: number; cardCents: number; refundedCents: number;
  collectableCents: number;
  cardCollectableCents: number;
  owedCents: number;
};

export function visitBalance(l: VisitLedger): VisitBalance | null {
  const own = positionOf(l, l.studioLive === true);
  if (!own) return null;
  return { ...own, cardCollectableCents: l.cardAssumesLive === true ? own.collectableCents : own.testCardRoomCents };
}

function positionOf(l: VisitLedger, studioLive: boolean): (Omit<VisitBalance, "cardCollectableCents"> & { testCardRoomCents: number }) | null {
  if (!l.bill) return null;
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  const confirmedCents = sum(l.externals.filter((e) => e.state === "confirmed").map((e) => e.amountCents));
  const pendingCents = sum(l.externals.filter((e) => e.state === "pending_confirmation").map((e) => e.amountCents));
  const countsCard = (c: { test?: boolean }) => !(studioLive && c.test === true);
  const cardCents = sum(l.cards.filter((c) => ["ready", "pending_stripe", "succeeded"].includes(c.status) && c.expired !== true && countsCard(c)).map((c) => c.amountCents));
  const refundedCents = sum(l.refunds.filter((r) => r.status === "succeeded").map((r) => r.amountCents));
  const reducedCents = sum(l.refunds.filter((r) => r.status === "succeeded" && r.kind === "price_reduction" && countsCard(r)).map((r) => r.amountCents));
  const liveCardCents = sum(l.cards.filter((c) => ["ready", "pending_stripe", "succeeded"].includes(c.status) && c.expired !== true && c.test !== true).map((c) => c.amountCents));
  const reducedRealCents = sum(l.refunds.filter((r) => r.status === "succeeded" && r.kind === "price_reduction" && r.test !== true).map((r) => r.amountCents));
  const collectableCents = Math.max(0, l.bill.totalCents - confirmedCents - pendingCents - liveCardCents + reducedRealCents);
  const testCardRoomCents = Math.max(0, l.bill.totalCents - confirmedCents - pendingCents - cardCents + reducedCents);
  const receivedCardCents = sum(l.cards.filter((c) => c.status === "succeeded" && c.test !== true).map((c) => c.amountCents));
  const owedCents = Math.max(0, l.bill.totalCents - confirmedCents - receivedCardCents + reducedRealCents);
  const openingCents = l.bill.opening?.amountCents ?? 0;
  return { totalCents: l.bill.totalCents + openingCents, confirmedCents: confirmedCents + openingCents, pendingCents, cardCents: liveCardCents, refundedCents, collectableCents, testCardRoomCents, owedCents };
}

export type VisitPaymentStatus = { kind: "part"; partPaid: PartPaid } | { kind: "not_confirmed" } | { kind: "none" };

export function visitPaymentStatus(l: VisitLedger): VisitPaymentStatus {
  const balance = visitBalance(l);
  if (!balance) return { kind: "none" };
  if (l.cards.some((c) => c.status === "pending_stripe" && c.test !== true)) return { kind: "not_confirmed" };
  if (l.reviewOpen === true || (l.reviews ?? []).length > 0 || l.refunds.some((r) => r.status === "pending_stripe" && r.test !== true)) return { kind: "none" };
  const part = partPaid({
    totalCents: balance.totalCents,
    owedCents: balance.owedCents,
    returnedCents: l.refunds.filter((r) => r.status === "succeeded" && r.kind !== "price_reduction" && r.test !== true).reduce((n, r) => n + r.amountCents, 0),
    unconfirmedCents: balance.pendingCents,
  });
  return part ? { kind: "part", partPaid: part } : { kind: "none" };
}

// Constraint: the client's own money, also what is prepared or on its way, never the insurer's.
export function clientCommittedOnBill(l: VisitLedger, exceptAttemptId?: string): number {
  const sum = (xs: readonly { amountCents: number }[]) => xs.reduce((a, x) => a + x.amountCents, 0);
  const counts = (x: { test?: boolean }) => !(l.studioLive === true && x.test === true);
  const own = l.externals.filter((e) => !e.insurer && e.state !== "voided");
  const cards = l.cards.filter((c) => ["ready", "pending_stripe", "succeeded"].includes(c.status) && c.expired !== true && c.id !== exceptAttemptId && counts(c));
  const ids = new Set([...own, ...cards].map((x) => x.id));
  const back = l.refunds.filter((r) => r.status === "succeeded" && ids.has(r.attemptId ?? r.externalPaymentId ?? ""));
  const earlier = (l.earlier ?? []).filter(counts).reduce((n, c) => n + c.amountCents - (c.refundStatus === "succeeded" ? c.refundAmountCents ?? c.amountCents : 0), 0);
  return Math.max(0, sum(own) + sum(cards) - sum(back) + earlier);
}

export const INSURER_PAYMENT_LABEL = "Insurer payment";
export type HistoryLine = {
  key: string;
  label: string;
  amountCents: number;
  direction: "in" | "out";
  status: "received" | "pending" | "voided" | "failed" | "in_progress" | "refund_in_progress" | "refund_needs_review" | "refund_reviewed" | "not_sent" | "cancelled" | "expired" | "corrected";
  at: string;
  reason?: string;
  test?: boolean;
  reviewed?: RefundReviewMark;
};
export const TEST_PAYMENT_LABEL = "Test payment";
export const TEST_REFUND_LABEL = "Test refund";
export const TEST_EXCLUDED_NOTE = "Excluded from statements and analytics.";

const METHOD_LABEL: Record<ExternalMethod, string> = { paid_cash: "Cash", paid_e_transfer: "E-transfer", paid_other_external: "Transfer or other" };
export const methodLabel = (m: ExternalMethod) => METHOD_LABEL[m];

type RefundEntry = { status: string; attemptId?: string | null; externalPaymentId?: string | null; reviewed?: RefundReviewMark };

function latestFailedPerPayment<T extends RefundEntry>(refunds: readonly T[], counts: (r: T) => boolean): T[] {
  const latest = new Map<string, T>();
  refunds.forEach((r, i) => {
    if (!counts(r)) return;
    latest.set(r.attemptId ? `card:${r.attemptId}` : r.externalPaymentId ? `ext:${r.externalPaymentId}` : `own:${i}`, r);
  });
  return [...latest.values()].filter((r) => r.status === "failed");
}

// Constraint: Sam 7 Dec; a failed refund needs review until the owner marks it or another refund follows it.
export function refundsNeedingReview<T extends RefundEntry>(refunds: readonly T[], counts: (r: T) => boolean): Set<T> {
  return new Set(latestFailedPerPayment(refunds, counts).filter((r) => !r.reviewed));
}

export function refundsReviewed<T extends RefundEntry>(refunds: readonly T[], counts: (r: T) => boolean): Set<T> {
  return new Set(latestFailedPerPayment(refunds, counts).filter((r) => r.reviewed));
}

export function historyLines(l: VisitLedger): HistoryLine[] {
  const lines: HistoryLine[] = [];
  for (const e of l.earlier ?? []) {
    const test = e.test === true ? { test: true } : {};
    lines.push({ key: `earlier-card:${e.id}`, label: EARLIER_CARD_LABEL, amountCents: e.amountCents, direction: "in", at: e.chargedAt, status: "received", ...test });
    if (e.refundStatus === "succeeded" && typeof e.refundAmountCents === "number" && e.refundAmountCents > 0) {
      lines.push({ key: `earlier-refund:${e.id}`, label: EARLIER_REFUND_LABEL, amountCents: e.refundAmountCents, direction: "out", at: e.refundedAt ?? e.chargedAt, status: "received", ...test });
    }
  }
  const opening = l.bill?.opening;
  if (opening && opening.amountCents > 0) {
    lines.push({ key: `opening:${opening.id}`, label: methodLabel(opening.method), amountCents: opening.amountCents, direction: "in", at: opening.at, status: "received" });
  }
  for (const c of opening?.corrected ?? []) {
    lines.push({ key: `corrected:${c.id}`, label: methodLabel(c.method), amountCents: c.amountCents, direction: "in", at: c.at, status: "corrected", reason: c.reason });
  }
  for (const c of l.cards) {
    lines.push({
      key: `card:${c.id}`, label: c.test ? TEST_PAYMENT_LABEL : "Card", test: c.test === true, amountCents: c.amountCents, direction: "in", at: c.at,
      status: c.expired === true ? "expired" : c.status === "succeeded" ? "received" : c.status === "pending_stripe" ? "in_progress" : c.status === "ready" ? "not_sent" : c.status === "cancelled" ? "cancelled" : "failed",
    });
  }
  for (const e of l.externals) {
    lines.push({
      key: `ext:${e.id}`, label: e.insurer ? INSURER_PAYMENT_LABEL : methodLabel(e.method), amountCents: e.amountCents, direction: "in", at: e.at,
      status: e.state === "confirmed" ? "received" : e.state === "pending_confirmation" ? "pending" : e.correctedReason ? "corrected" : "voided",
      ...(e.correctedReason ? { reason: e.correctedReason } : {}),
    });
  }
  const needsReview = refundsNeedingReview(l.refunds, (r) => r.test !== true);
  const reviewed = refundsReviewed(l.refunds, (r) => r.test !== true);
  for (const r of l.refunds) {
    const what = r.observed ? OBSERVED_REFUND_LABEL : r.kind === "price_reduction" ? "Price reduced, money returned" : "Payment returned";
    const from = r.attemptId ? "card" : l.externals.some((e) => e.insurer && e.id === r.externalPaymentId) ? "insurer payment" : "cash or transfer";
    lines.push({
      key: `refund:${r.id}`, label: r.test ? TEST_REFUND_LABEL : r.observed ? `${what} (card)` : `${what} (${from})`, test: r.test === true, amountCents: r.amountCents, direction: "out", at: r.at,
      status: r.status === "succeeded" ? "received" : r.status === "pending_stripe" ? "refund_in_progress" : needsReview.has(r) ? "refund_needs_review" : reviewed.has(r) ? "refund_reviewed" : "failed",
      ...(reviewed.has(r) && r.reviewed ? { reviewed: r.reviewed } : {}),
    });
  }
  return lines.sort((a, b) => a.at.localeCompare(b.at) || a.key.localeCompare(b.key));
}

export const STATUS_LABEL: Record<HistoryLine["status"], string> = {
  received: "Received", pending: "Waiting for confirmation", voided: "Voided", failed: "Failed", refund_needs_review: REFUND_REVIEW_HEADING, refund_reviewed: "Refund reviewed", in_progress: "Checking payment status", refund_in_progress: "Checking refund status", not_sent: "Prepared, not charged (holds this amount)", cancelled: "Cancelled", expired: "Expired", corrected: "Corrected, not counted",
};

export const historyStatusText = (l: HistoryLine) => (l.reviewed ? refundReviewedLabel(l.reviewed) : l.reason ? `${STATUS_LABEL[l.status]}: ${l.reason}` : STATUS_LABEL[l.status]);

export type CorrectablePayment = { id: string; method: ExternalMethod; label: string; amountCents: number };

// Constraint: only cash and transfers with no refund; a card payment is Stripe's record.
export function correctablePayments(l: VisitLedger): CorrectablePayment[] {
  const opening = l.bill?.opening;
  const refunded = new Set(l.refunds.filter((r) => r.status !== "failed").map((r) => r.externalPaymentId));
  return [
    ...(opening ? [{ id: opening.id, method: opening.method, label: `First payment, ${methodLabel(opening.method).toLowerCase()}`, amountCents: opening.amountCents }] : []),
    ...l.externals.filter((e) => e.state === "confirmed" && !refunded.has(e.id)).map((e) => ({ id: e.id, method: e.method, label: methodLabel(e.method), amountCents: e.amountCents })),
  ];
}

export function correctionBlocked(l: VisitLedger): string | null {
  if (l.cards.some((c) => (c.status === "ready" || c.status === "pending_stripe") && c.expired !== true)) return commandNote("payment_in_progress").message;
  if (l.reviewOpen === true || (l.reviews ?? []).length > 0) return commandNote("review_open").message;
  if (l.refunds.some((r) => r.status === "pending_stripe")) return commandNote("refund_pending").message;
  return null;
}

export type CommandNote = { tone: "ok" | "info" | "blocked"; message: string };

const MONEY = (c: number, cur: VisitCurrency | null) => formatMoney(c, cur);

export function commandNote(code: string, ctx: { collectableCents?: number; currency?: VisitCurrency | null } = {}): CommandNote {
  const left = typeof ctx.collectableCents === "number" ? ` ${MONEY(ctx.collectableCents, ctx.currency ?? null)} is still collectable.` : "";
  switch (code) {
    case "created": case "exists": return { tone: "ok", message: "The bill for this visit is ready." };
    case "recorded": return { tone: "ok", message: "Payment recorded." };
    case "already_recorded": return { tone: "info", message: "That payment was already recorded, so nothing was added." };
    case "confirmed": return { tone: "ok", message: "Transfer confirmed. It now counts as received." };
    case "already_confirmed": return { tone: "info", message: "That transfer was already confirmed." };
    case "voided": return { tone: "ok", message: "Transfer cancelled. Its amount can be collected again." };
    case "already_voided": return { tone: "info", message: "That transfer was already cancelled." };
    case "requested": return { tone: "ok", message: "Refund recorded." };
    case "already_requested": return { tone: "info", message: "That refund was already recorded, so nothing was added." };
    case "reserved_for_pending_transfer": case "PY001":
      return { tone: "blocked", message: "This amount is reserved for a pending transfer. Confirm the transfer when the money arrives, or cancel it to collect this amount another way." };
    case "exceeds_balance": case "PY002":
      return { tone: "blocked", message: `That is more than is still collectable on this visit.${left}` };
    case "refund_failed": return { tone: "blocked", message: "Stripe could not complete this refund. Nothing was returned." };
    case "exceeds_refundable": return { tone: "blocked", message: "That is more than is left to refund on this payment. Choose a smaller amount." };
    case "exceeds_bill": return { tone: "blocked", message: "A price reduction cannot be more than the bill." };
    case "confirmed_is_final": return { tone: "blocked", message: "A confirmed payment cannot be cancelled. If the money went back to the client, record a refund." };
    case "payment_not_refundable": return { tone: "blocked", message: "That payment has not been received, so it cannot be refunded." };
    case "method_unavailable": return { tone: "blocked", message: "E-transfer is not used for a US studio. Record it as a transfer or other payment." };
    case "not_completed": return { tone: "blocked", message: "Finish the visit before taking payment." };
    case "already_settled": return { tone: "blocked", message: "This visit already has a recorded outcome (paid another way or waived), so it cannot be split. The studio owner can correct that record first." };
    case "card_attempt_prepared": return { tone: "blocked", message: "A card payment is already prepared for this visit. Finish it or cancel it first, then split the payment." };
    case "cancelled": return { tone: "ok", message: "Cancelled. Its amount can be collected again." };
    case "already_cancelled": return { tone: "info", message: "That card payment was already cancelled." };
    case "not_cancellable": return { tone: "blocked", message: "That card payment has already been sent, so it cannot be cancelled. Reload the page to see where it stands." };
    case "card_payment_exists": return { tone: "blocked", message: "This visit already has a card payment, so it cannot be split." };
    case "corrected": return { tone: "ok", message: "Payment corrected. The old record stays in the payment history." };
    case "already_corrected": return { tone: "info", message: "That payment was already corrected, so nothing more was changed." };
    case "transfer_pending": return { tone: "blocked", message: "That transfer is still waiting for confirmation. Confirm it or cancel it instead." };
    case "payment_changed": return { tone: "blocked", message: "That payment was changed on another screen. Reload the page and check the payment history." };
    case "not_a_payment": return { tone: "blocked", message: "That record is not a payment that was received. Reload the page." };
    case "card_payment_not_corrected": return { tone: "blocked", message: "A card payment cannot be edited, because Stripe holds the record. To give money back, use Refund payment." };
    case "nothing_to_correct": return { tone: "blocked", message: "That is what the record already says. Change the amount or how it was paid." };
    case "payment_in_progress": return { tone: "blocked", message: "A card payment for this visit has not finished. Wait for it, or cancel it if it was not charged, then correct the payment." };
    case "payment_refunded": return { tone: "blocked", message: "Part of that payment was refunded, so its record cannot be changed. Record the difference as another refund or payment." };
    case "exceeds_visit_total": return { tone: "blocked", message: "That would count more than this visit costs. If the client paid too much, give the extra back and record only what you kept." };
    case "card_minimum": return { tone: "blocked", message: "A card payment must be at least $0.50. Record cash or a transfer instead." };
    case "no_part_payment": return { tone: "blocked", message: "This visit has no part payment left to collect on. Reload the page." };
    case "recorded_fee_changed": return { tone: "blocked", message: "This visit's payment records hold different prices, so the balance cannot be worked out. Nothing was collected." };
    case "balance_changed": return { tone: "blocked", message: "The balance changed while checkout was open. Reload the page, check the amount, and try again." };
    case "currency_changed": return { tone: "blocked", message: "The first payment was recorded in another currency, so Hone cannot collect the balance on this visit." };
    case "price_missing": return { tone: "blocked", message: "Check the fee for this visit first: it has no price." };
    case "insurance_unreadable": return { tone: "blocked", message: INSURANCE_UNREADABLE_ERROR };
    case "over_client_part": return { tone: "blocked", message: OVER_CLIENT_PART_ERROR };
    case "no_bill": return { tone: "blocked", message: "This visit has no bill yet. Reload the page and try again." };
    case "split_payments_off": return { tone: "blocked", message: "Split payments are not switched on for this studio." };
    case "not_owner": return { tone: "blocked", message: "Only the studio owner can do that." };
    case "not_found": return { tone: "blocked", message: "That was not found in this studio. Reload the page." };
    case "submission_reused": return { tone: "blocked", message: "That form was already used for a different amount. Reload the page and enter it again." };
    case "review_open": return { tone: "blocked", message: "A refund made in your Stripe dashboard is waiting for you to confirm it. Confirm it first, then refund again." };
    case "resolved": return { tone: "ok", message: "Recorded. This refund now counts on the visit." };
    case "reviewed": return { tone: "ok", message: "Marked reviewed." };
    case "already_reviewed": return { tone: "info", message: "That refund was already marked reviewed." };
    case "not_failed": return { tone: "blocked", message: "That refund has not failed, so there is nothing to mark. Reload the page." };
    case "already_resolved": case "already_covered": return { tone: "info", message: "That refund was already recorded." };
    case "not_settled": return { tone: "info", message: "Stripe has not finished this refund yet. Check back shortly." };
    case "refund_pending": return { tone: "blocked", message: "A refund started here is still being completed by Stripe. Wait for it to finish, then confirm this one." };
    case "over_capacity": return { tone: "blocked", message: "This refund plus the others is more than the payment. It is left for support to review." };
    case "payment_mode_mismatch": return { tone: "blocked", message: "This payment was made in Stripe test mode, so it cannot be refunded from the live account. Nothing was changed." };
    case "fee_changed": return { tone: "blocked", message: "The price changed while checkout was open. Review the current fee, then split again." };
    case "invalid_input": return { tone: "blocked", message: "Check the amount and the details, then try again." };
    case "tax_timezone_missing": return { tone: "blocked", message: TAX_TIMEZONE_MISSING_MESSAGE };
    case "tax_unavailable": return { tone: "blocked", message: TAX_UNAVAILABLE_MESSAGE };
    case "tax_reduction_unsupported": return { tone: "blocked", message: TAX_REDUCTION_UNSUPPORTED_MESSAGE };
    default: return { tone: "blocked", message: "That did not go through and nothing was changed. Reload the page and check before trying again." };
  }
}

export const CHECKING_PAYMENT_STATUS = "Checking payment status";

export type CardPhase =
  | { phase: "idle" }
  | { phase: "preparing" }
  | { phase: "charging"; attemptId: string }
  | { phase: "unknown"; attemptId: string }
  | { phase: "succeeded"; attemptId: string }
  | { phase: "failed"; attemptId: string | null; message: string };

export type CardEvent =
  | { type: "submit" }
  | { type: "prepared"; attemptId: string }
  | { type: "prepare_refused"; text: string }
  | { type: "result"; outcome: "succeeded" | "failed" | "unknown"; text?: string; attemptId?: string }
  | { type: "lost_response"; attemptId?: string }
  | { type: "status"; outcome: "succeeded" | "failed" | "unknown"; text?: string; attemptId?: string }
  | { type: "restore"; attemptId: string }
  | { type: "ledger_settled"; attemptId: string; status: "succeeded" | "failed" };

export function cardReduce(s: CardPhase, e: CardEvent): CardPhase {
  switch (e.type) {
    case "submit": return s.phase === "idle" || s.phase === "failed" || s.phase === "succeeded" ? { phase: "preparing" } : s;
    case "prepared": return s.phase === "preparing" ? { phase: "charging", attemptId: e.attemptId } : s;
    case "prepare_refused": return s.phase === "preparing" ? { phase: "failed", attemptId: null, message: e.text } : s;
    case "restore":
      if (s.phase === "idle") return { phase: "unknown", attemptId: e.attemptId };
      if ((s.phase === "succeeded" || s.phase === "failed") && s.attemptId !== e.attemptId) return { phase: "unknown", attemptId: e.attemptId };
      return s;
    case "ledger_settled":
      if (s.phase !== "unknown" || s.attemptId !== e.attemptId) return s;
      return e.status === "succeeded" ? { phase: "succeeded", attemptId: e.attemptId } : { phase: "failed", attemptId: e.attemptId, message: "The card was not charged." };
    case "lost_response":
      if (e.attemptId !== undefined && s.phase !== "idle" && s.phase !== "preparing" && s.attemptId !== e.attemptId) return s;
      return s.phase === "charging" ? { phase: "unknown", attemptId: s.attemptId } : s;
    case "result": case "status": {
      if (s.phase !== "charging" && s.phase !== "unknown") return s;
      if (e.attemptId !== undefined && s.attemptId !== e.attemptId) return s;
      if (e.outcome === "succeeded") return { phase: "succeeded", attemptId: s.attemptId };
      if (e.outcome === "failed") return { phase: "failed", attemptId: s.attemptId, message: e.text ?? "The card was not charged." };
      return { phase: "unknown", attemptId: s.attemptId };
    }
  }
}

export type Submissions = Readonly<Record<string, string>>;
export const chargeFingerprint = (a: { tender: string; cents: number | null; currency: string }) => `charge|${a.tender}|${a.cents ?? "x"}|${a.currency}`;
export const refundFingerprint = (a: { paymentId: string; cents: number | null; kind: string; reason: string }) => `refund|${a.paymentId}|${a.cents ?? "x"}|${a.kind}|${a.reason.trim()}`;
export const correctionFingerprint = (a: { paymentId: string; cents: number | null; method: string; reason: string }) => `correct|${a.paymentId}|${a.cents ?? "x"}|${a.method}|${a.reason.trim()}`;
export function submissionFor(subs: Submissions, fingerprint: string, mint: () => string): { id: string; next: Submissions } {
  const held = subs[fingerprint];
  if (held) return { id: held, next: subs };
  const id = mint();
  return { id, next: { ...subs, [fingerprint]: id } };
}
export function settleSubmission(subs: Submissions, fingerprint: string): Submissions {
  if (!(fingerprint in subs)) return subs;
  const next = { ...subs }; delete next[fingerprint];
  return next;
}

export const SUCCESS_CODES = [
  "created", "exists", "recorded", "already_recorded", "confirmed", "already_confirmed", "voided", "already_voided",
  "requested", "already_requested", "cancelled", "already_cancelled", "resolved", "already_resolved", "already_covered", "reviewed", "already_reviewed",
  "corrected", "already_corrected",
] as const;
export const RELEASE_ANY_CODES = ["refund_failed", "submission_reused"] as const;
export const KEEP_CODES = [
  "unavailable", "not_owner", "not_found", "split_payments_off", "invalid_input", "no_bill", "method_unavailable", "reserved_for_pending_transfer", "PY001",
  "exceeds_balance", "PY002", "exceeds_refundable", "exceeds_bill", "confirmed_is_final", "payment_not_refundable", "not_completed", "already_settled",
  "card_attempt_prepared", "not_cancellable", "card_payment_exists", "price_missing", "fee_changed", "payment_mode_mismatch", "review_open", "not_settled", "refund_pending", "over_capacity", "not_failed",
  "tax_timezone_missing", "tax_unavailable", "tax_reduction_unsupported", "insurance_unreadable", "over_client_part", "no_part_payment", "balance_changed", "recorded_fee_changed", "currency_changed",
  "transfer_pending", "payment_changed", "not_a_payment", "card_payment_not_corrected", "nothing_to_correct", "payment_in_progress", "payment_refunded", "exceeds_visit_total", "card_minimum",
] as const;
export type KnownCommandCode = (typeof SUCCESS_CODES)[number] | (typeof RELEASE_ANY_CODES)[number] | (typeof KEEP_CODES)[number];
const KNOWN = new Set<string>([...SUCCESS_CODES, ...RELEASE_ANY_CODES, ...KEEP_CODES]);

function dispositionOfKnown(code: KnownCommandCode, ok: boolean): "release" | "keep" {
  switch (code) {
    case "created": case "exists": case "recorded": case "already_recorded": case "confirmed": case "already_confirmed": case "voided": case "already_voided":
    case "requested": case "already_requested": case "cancelled": case "already_cancelled": case "resolved": case "already_resolved": case "already_covered":
    case "reviewed": case "already_reviewed": case "corrected": case "already_corrected":
      return ok ? "release" : "keep";
    case "refund_failed": case "submission_reused":
      return "release";
    case "unavailable": case "not_owner": case "not_found": case "split_payments_off": case "invalid_input": case "no_bill": case "method_unavailable":
    case "reserved_for_pending_transfer": case "PY001": case "exceeds_balance": case "PY002": case "exceeds_refundable": case "exceeds_bill": case "confirmed_is_final":
    case "payment_not_refundable": case "not_completed": case "already_settled": case "card_attempt_prepared": case "not_cancellable": case "card_payment_exists":
    case "price_missing": case "fee_changed": case "payment_mode_mismatch": case "review_open": case "not_settled": case "refund_pending": case "over_capacity":
    case "not_failed":
    case "tax_timezone_missing": case "tax_unavailable": case "tax_reduction_unsupported": case "insurance_unreadable": case "over_client_part": case "no_part_payment": case "balance_changed": case "recorded_fee_changed": case "currency_changed":
    case "transfer_pending": case "payment_changed": case "not_a_payment": case "card_payment_not_corrected": case "nothing_to_correct":
    case "payment_in_progress": case "payment_refunded": case "exceeds_visit_total": case "card_minimum":
      return "keep";
    default: { const unlisted: never = code; void unlisted; return "keep"; }
  }
}
export function idDisposition(r: { ok: boolean; code: string; checking?: boolean }): "release" | "keep" {
  if (r.checking) return "keep";
  if (typeof r.code !== "string" || !KNOWN.has(r.code)) return "keep";
  return dispositionOfKnown(r.code as KnownCommandCode, r.ok === true);
}

export type AttemptBindings = Readonly<Record<string, string>>;
export const bindAttempt = (bound: AttemptBindings, attemptId: string, fingerprint: string): AttemptBindings => ({ ...bound, [attemptId]: fingerprint });
const CARD_CHARGE_PREFIX = "charge|card|";
export function releaseCardAttempt(subs: Submissions, bound: AttemptBindings, attemptId: string): { subs: Submissions; bound: AttemptBindings } {
  const nextBound = { ...bound }; delete nextBound[attemptId];
  const open = new Set(Object.values(nextBound));
  const nextSubs: Record<string, string> = {};
  for (const [fp, id] of Object.entries(subs)) {
    const isCardCharge = fp.startsWith(CARD_CHARGE_PREFIX);
    if (isCardCharge && !open.has(fp)) continue;
    nextSubs[fp] = id;
  }
  return { subs: nextSubs, bound: nextBound };
}

export type Awaiting = ReadonlyArray<{ fp: string; refundId: string | null }>;
export const awaitRefund = (awaiting: Awaiting, fp: string, refundId: string | null): Awaiting =>
  awaiting.some((a) => a.fp === fp) ? awaiting.map((a) => (a.fp === fp ? { fp, refundId: refundId ?? a.refundId } : a)) : [...awaiting, { fp, refundId }];
export const awaitFromAnswer = (awaiting: Awaiting, fp: string, r: { checking?: boolean; refundId?: string | null }): Awaiting =>
  r.checking && r.refundId ? awaitRefund(awaiting, fp, r.refundId) : awaiting;
export function settleFromLedger(subs: Submissions, awaiting: Awaiting, pendingRefundIds: readonly string[]): { subs: Submissions; awaiting: Awaiting } {
  const done = (a: { fp: string; refundId: string | null }) => (a.refundId ? !pendingRefundIds.includes(a.refundId) : pendingRefundIds.length === 0);
  const released = awaiting.filter(done);
  if (released.length === 0) return { subs, awaiting };
  return { subs: released.reduce((m, a) => settleSubmission(m, a.fp), subs), awaiting: awaiting.filter((a) => !done(a)) };
}
export function releaseRefund(subs: Submissions, awaiting: Awaiting, refundId: string): { subs: Submissions; awaiting: Awaiting } {
  const mine = awaiting.filter((a) => a.refundId === refundId);
  return { subs: mine.reduce((m, a) => settleSubmission(m, a.fp), subs), awaiting: awaiting.filter((a) => a.refundId !== refundId) };
}

export function reconcileRefundSelection(selected: string, options: ReadonlyArray<{ id: string; cents: number }>): string {
  if (options.some((o) => o.id === selected && o.cents > 0)) return selected;
  return options.find((o) => o.cents > 0)?.id ?? "";
}
export function refundSendable(selected: { cents: number } | undefined, cents: number | null, reason: string): boolean {
  return !!selected && cents !== null && cents > 0 && cents <= selected.cents && reason.trim() !== "";
}

// Constraint: start a new charge only from idle or after a definite result.
export const unresolvedCardAttempt = (l: VisitLedger): string | null => l.cards.find((c) => c.status === "pending_stripe")?.id ?? null;
export const canStartCharge = (s: CardPhase) => s.phase === "idle" || s.phase === "failed" || s.phase === "succeeded";
export const showCheckingStatus = (s: CardPhase) => s.phase === "unknown";

export type BilledVisitRows = {
  totalCents: number;
  tax?: RecordedTax | null;
  currency: string;
  externals: ReadonlyArray<{ amountCents: number; state: string }>;
  refunds: ReadonlyArray<{ amountCents: number; status: string; kind?: string; uncounted?: boolean; attemptId?: string | null; externalPaymentId?: string | null; reviewed?: RefundReviewMark }>;
  cards?: ReadonlyArray<{ status: string | null; amountCents: number | null; currency: string | null }>;
  reviewOpen?: boolean;
  // Constraint: with an opening, `totalCents` is the balance after it and `tax` is the whole visit's.
  openingCents?: number;
};

export type BilledRefundAnswer = "refund_needs_review" | "refund_pending" | null;

// Constraint: the same ledger and rule as the payments view.
export function billedRefundAnswer(refunds: BilledVisitRows["refunds"]): BilledRefundAnswer {
  const counts = (r: BilledVisitRows["refunds"][number]) => r.uncounted !== true;
  if (refundsNeedingReview(refunds, counts).size > 0) return "refund_needs_review";
  if (refunds.some((r) => counts(r) && r.status === "pending_stripe")) return "refund_pending";
  return null;
}

export function billedRefundReviewedLabel(refunds: BilledVisitRows["refunds"]): string | null {
  const counts = (r: BilledVisitRows["refunds"][number]) => r.uncounted !== true;
  if (refundsNeedingReview(refunds, counts).size > 0) return null;
  const mark = [...refundsReviewed(refunds, counts)].at(-1)?.reviewed;
  return mark ? refundReviewedLabel(mark) : null;
}

export type BilledOutstanding =
  | { kind: "paid" }
  | { kind: "amount_unavailable" }
  | { kind: "owed"; outstandingCents: number; currency: string; quoteCents: number; cardKeptCents: number; collectedCents: number };

export function billedOutstanding(
  bill: BilledVisitRows,
  cards: ReadonlyArray<{ status: string | null; amountCents: number | null; currency: string | null }>,
): BilledOutstanding {
  const cur = bill.currency.toLowerCase();
  if (cur !== "cad" && cur !== "usd") return { kind: "amount_unavailable" };
  let cardKept = 0;
  for (const c of cards) {
    if (c.status === "pending_stripe") return { kind: "amount_unavailable" };
    if (c.status !== "succeeded") continue;
    if (typeof c.amountCents !== "number" || (c.currency !== null && c.currency.toLowerCase() !== cur)) return { kind: "amount_unavailable" };
    cardKept += c.amountCents;
  }
  if (bill.refunds.some((r) => r.status === "pending_stripe")) return { kind: "amount_unavailable" };
  const collected = bill.externals.filter((e) => e.state === "confirmed").reduce((n, e) => n + e.amountCents, 0);
  const handedBack = bill.refunds.filter((r) => r.status === "succeeded" && r.kind === "price_reduction" && !r.uncounted).reduce((n, r) => n + r.amountCents, 0);
  const owed = bill.totalCents - collected - cardKept + handedBack;
  if (owed <= 0) return { kind: "paid" };
  const openingCents = bill.openingCents ?? 0;
  return { kind: "owed", outstandingCents: owed, currency: cur, quoteCents: bill.totalCents + openingCents, cardKeptCents: cardKept, collectedCents: collected + openingCents };
}

export const billedUnconfirmedCents = (bill: BilledVisitRows): number =>
  bill.externals.filter((e) => e.state === "pending_confirmation").reduce((n, e) => n + e.amountCents, 0);

export function billedPartPaid(bill: BilledVisitRows, owedCents: number, insurerCents = 0): PartPaid | null {
  return partPaid({
    totalCents: bill.totalCents + (bill.openingCents ?? 0),
    owedCents,
    insurerCents,
    returnedCents: bill.refunds.filter((r) => r.status === "succeeded" && r.kind !== "price_reduction" && !r.uncounted).reduce((n, r) => n + r.amountCents, 0),
    unconfirmedCents: billedUnconfirmedCents(bill),
  });
}

export const keepsRefundForBilledVisit = (r: { legacy: boolean; attemptId: string | null }, billedAttemptIds: ReadonlySet<string>): boolean =>
  !r.legacy || (r.attemptId !== null && billedAttemptIds.has(r.attemptId));

type ReadResult = { error?: unknown; data?: unknown };
// Security: ledger tables are owner-only under RLS, so an empty read from anyone else proves nothing; refuse.
export function splitMoneyFound(r: { owner: ReadResult; bill: ReadResult; external: ReadResult; card: ReadResult }): boolean {
  if (r.owner.error || r.owner.data !== true) return true;
  for (const x of [r.bill, r.external, r.card]) {
    if (x.error || !Array.isArray(x.data)) return true;
    if (x.data.length > 0) return true;
  }
  return false;
}
