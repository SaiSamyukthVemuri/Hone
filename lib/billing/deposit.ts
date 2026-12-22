import type Stripe from "stripe";

import { parsePaymentCurrency, type PaymentCurrency } from "@/lib/billing/payment-jurisdiction";
import type { YearMonth } from "@/lib/finance/statement-period";

type EntryType = Stripe.BalanceTransaction.Type;
export type DepositGroup = "payments" | "refunds" | "fees" | "adjustments";

// Constraint: null means the money is shown as unresolved, never guessed.
const GROUP: Record<EntryType, DepositGroup | null> = {
  charge: "payments",
  payment: "payments",
  refund: "refunds",
  payment_refund: "refunds",
  refund_failure: "refunds",
  payment_failure_refund: "refunds",
  stripe_fee: "fees",
  stripe_fx_fee: "fees",
  tax_fee: "fees",
  adjustment: "adjustments",
  payment_reversal: "adjustments",
  payout_failure: "adjustments",
  payout_cancel: "adjustments",
  payout: "adjustments",
  payout_minimum_balance_hold: "adjustments",
  payout_minimum_balance_release: "adjustments",
  payment_network_reserve_hold: "adjustments",
  payment_network_reserve_release: "adjustments",
  reserve_hold: "adjustments",
  reserve_release: "adjustments",
  reserve_transaction: "adjustments",
  reserved_funds: "adjustments",
  topup: "adjustments",
  topup_reversal: "adjustments",
  contribution: "adjustments",
  advance: null,
  advance_funding: null,
  anticipation_repayment: null,
  application_fee: null,
  application_fee_refund: null,
  climate_order_purchase: null,
  climate_order_refund: null,
  connect_collection_transfer: null,
  fee_credit_funding: null,
  inbound_transfer: null,
  inbound_transfer_reversal: null,
  issuing_authorization_hold: null,
  issuing_authorization_release: null,
  issuing_dispute: null,
  issuing_transaction: null,
  obligation_outbound: null,
  obligation_reversal_inbound: null,
  payment_unreconciled: null,
  stripe_balance_payment_debit: null,
  stripe_balance_payment_debit_reversal: null,
  transfer: null,
  transfer_cancel: null,
  transfer_failure: null,
  transfer_refund: null,
};

export function depositGroup(type: string): DepositGroup | null {
  return Object.hasOwn(GROUP, type) ? GROUP[type as EntryType] : null;
}

export type DepositHead = {
  readonly id: string;
  readonly amountCents: number;
  readonly currency: PaymentCurrency;
  readonly arrivesOn: string;
  readonly status: "paid" | "on_the_way" | "failed" | "cancelled";
  readonly breakdown: "ready" | "in_progress" | "not_listed";
  readonly reversed: boolean;
};

export type DepositEntry = {
  readonly id: string;
  readonly type: string;
  readonly category: string;
  readonly sourceId: string | null;
  readonly refundOf: string | null;
  readonly refundStatus: string | null;
  readonly amountCents: number;
  readonly feeCents: number;
  readonly netCents: number;
  readonly currency: string;
  readonly createdAt: string;
  readonly fees: ReadonlyArray<{ readonly type: string; readonly cents: number }>;
};

const isCents = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v);
const isSeconds = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0 && v < 1e11;
const idOf = (v: unknown): string | null => {
  const id = typeof v === "string" ? v : v && typeof v === "object" ? (v as { id?: unknown }).id : null;
  return typeof id === "string" && id.length > 0 ? id : null;
};

const STATUS: Record<string, DepositHead["status"]> = { paid: "paid", pending: "on_the_way", in_transit: "on_the_way", failed: "failed", canceled: "cancelled" };

export function parseDepositHead(raw: Partial<Stripe.Payout> | null | undefined): DepositHead | null {
  if (!raw || !isDepositId(raw.id)) return null;
  const currency = parsePaymentCurrency(raw.currency);
  const status = typeof raw.status === "string" && Object.hasOwn(STATUS, raw.status) ? STATUS[raw.status]! : null;
  if (!isCents(raw.amount) || currency === null || status === null || !isSeconds(raw.arrival_date)) return null;
  return {
    id: raw.id,
    amountCents: raw.amount,
    currency,
    arrivesOn: new Date(raw.arrival_date * 1000).toISOString().slice(0, 10),
    status,
    breakdown: raw.reconciliation_status === "completed" ? "ready" : raw.reconciliation_status === "in_progress" ? "in_progress" : "not_listed",
    reversed: idOf(raw.reversed_by) !== null,
  };
}

export function parseDepositEntry(raw: Partial<Stripe.BalanceTransaction> | null | undefined): DepositEntry | null {
  if (!raw || typeof raw.id !== "string" || typeof raw.type !== "string" || typeof raw.currency !== "string") return null;
  if (!isCents(raw.amount) || !isCents(raw.fee) || !isCents(raw.net) || !isSeconds(raw.created)) return null;
  const details = raw.fee_details ?? [];
  if (!Array.isArray(details) || details.some((d) => !d || !isCents(d.amount) || typeof d.type !== "string")) return null;
  const source = raw.source;
  const refund = source && typeof source === "object" && source.object === "refund" ? source : null;
  return {
    id: raw.id,
    type: raw.type,
    category: typeof raw.reporting_category === "string" ? raw.reporting_category : "",
    sourceId: idOf(source),
    refundOf: idOf(refund?.charge),
    refundStatus: refund?.status ?? null,
    amountCents: raw.amount,
    feeCents: raw.fee,
    netCents: raw.net,
    currency: raw.currency.toLowerCase(),
    createdAt: new Date(raw.created * 1000).toISOString(),
    fees: details.map((d) => ({ type: d.type, cents: d.amount })),
  };
}

export type DepositPart = { readonly label: string; readonly cents: number; readonly count: number };
export type DepositLine = { readonly group: DepositGroup; readonly cents: number; readonly count: number; readonly parts: readonly DepositPart[] };

export type DepositGap =
  | { readonly kind: "unknown_entry"; readonly entryId: string; readonly type: string; readonly cents: number }
  | { readonly kind: "entry_does_not_add_up"; readonly entryId: string; readonly cents: number }
  | { readonly kind: "other_currency"; readonly entryId: string; readonly currency: string; readonly entryCents: number }
  | { readonly kind: "entries_do_not_match_deposit"; readonly entriesCents: number; readonly cents: number };

export type DepositExplanation = {
  readonly lines: Record<DepositGroup, DepositLine>;
  readonly unresolvedCents: number;
  readonly gaps: readonly DepositGap[];
};

const FEE_LABEL: Record<string, string> = {
  stripe_fee: "Stripe fees",
  application_fee: "Hone payment fee",
  tax: "Tax on fees",
};

function entryLabel(e: DepositEntry, group: DepositGroup): string {
  if (group === "payments") return "Client payment";
  if (group === "fees") return e.type === "tax_fee" ? "Tax on fees" : "Stripe fees";
  if (e.type === "refund_failure") return "Failed refund, money returned";
  if (e.type === "payment_failure_refund") return "Payment that failed";
  if (group === "refunds") return "Refund to a client";
  if (e.category === "dispute") return "Card dispute";
  if (e.category === "dispute_reversal") return "Dispute won";
  if (e.type === "payment_reversal") return "Payment reversed by the bank";
  if (e.type === "payout_failure" || e.type === "payout_cancel") return "Earlier deposit returned to Stripe";
  if (e.type === "payout") return "Another deposit from the same balance";
  if (/reserve|minimum_balance/.test(e.type)) return "Held back or released by Stripe";
  if (e.type === "topup" || e.type === "topup_reversal") return "Money moved to or from Stripe";
  return "Other Stripe adjustment";
}

export function depositEntryLabel(e: DepositEntry): string {
  const group = depositGroup(e.type);
  return group === null ? "Not recognized" : entryLabel(e, group);
}

export function explainDeposit(head: DepositHead, entries: readonly DepositEntry[]): DepositExplanation {
  const totals: Record<DepositGroup, { cents: number; count: number; parts: Map<string, { cents: number; count: number }> }> = {
    payments: { cents: 0, count: 0, parts: new Map() },
    refunds: { cents: 0, count: 0, parts: new Map() },
    fees: { cents: 0, count: 0, parts: new Map() },
    adjustments: { cents: 0, count: 0, parts: new Map() },
  };
  const add = (group: DepositGroup, label: string, cents: number) => {
    const g = totals[group];
    const p = g.parts.get(label) ?? { cents: 0, count: 0 };
    g.cents += cents;
    g.count += 1;
    g.parts.set(label, { cents: p.cents + cents, count: p.count + 1 });
  };
  const gaps: DepositGap[] = [];
  let entriesCents = 0;

  for (const e of depositOwnEntries(head, entries)) {
    if (e.currency !== head.currency) {
      gaps.push({ kind: "other_currency", entryId: e.id, currency: e.currency, entryCents: e.netCents });
      continue;
    }
    entriesCents += e.netCents;
    const group = depositGroup(e.type);
    if (group === null) {
      gaps.push({ kind: "unknown_entry", entryId: e.id, type: e.type, cents: e.netCents });
      continue;
    }
    add(group, entryLabel(e, group), e.amountCents);
    let named = 0;
    for (const f of e.fees) {
      named += f.cents;
      if (f.cents !== 0) add("fees", Object.hasOwn(FEE_LABEL, f.type) ? FEE_LABEL[f.type]! : "Other fees", 0 - f.cents);
    }
    if (named !== e.feeCents) add("fees", "Fees Stripe did not itemize", named - e.feeCents);
    const gap = e.netCents - (e.amountCents - e.feeCents);
    if (gap !== 0) gaps.push({ kind: "entry_does_not_add_up", entryId: e.id, cents: gap });
  }

  if (entriesCents !== head.amountCents) gaps.push({ kind: "entries_do_not_match_deposit", entriesCents, cents: head.amountCents - entriesCents });

  const line = (group: DepositGroup): DepositLine => ({
    group,
    cents: totals[group].cents,
    count: totals[group].count,
    parts: [...totals[group].parts].map(([label, p]) => ({ label, ...p })),
  });
  const lines = { payments: line("payments"), refunds: line("refunds"), fees: line("fees"), adjustments: line("adjustments") };
  const explained = lines.payments.cents + lines.refunds.cents + lines.fees.cents + lines.adjustments.cents;
  return { lines, unresolvedCents: head.amountCents - explained, gaps };
}

// Constraint: Stripe lists the deposit itself among its entries; counting it would cancel the whole deposit out.
export function depositOwnEntries(head: DepositHead, entries: readonly DepositEntry[]): DepositEntry[] {
  const seen = new Set<string>();
  return entries.filter((e) => {
    if (seen.has(e.id) || (e.type === "payout" && e.sourceId === head.id)) return false;
    seen.add(e.id);
    return true;
  });
}

export type HoneMoneyState = "done" | "not_done" | "failed" | "to_confirm" | "payment_refunded";
export type HoneMoneyRecord = {
  readonly sourceId: string;
  readonly cents: number | null;
  readonly currency: string | null;
  readonly state: HoneMoneyState;
  readonly clientId: string | null;
};

type HoneEntry = {
  readonly entryId: string;
  readonly what: "payment" | "refund" | "failed_refund";
  readonly stripeCents: number;
  readonly createdAt: string;
};
export type HoneIssueKind = "not_in_hone" | "amount_differs" | "status_differs" | "cannot_compare" | "to_confirm";
export type HoneIssue = HoneEntry & {
  readonly kind: HoneIssueKind;
  readonly honeCents: number | null;
  readonly honeState: HoneMoneyState | null;
};
export type HoneNote = HoneEntry & { readonly kind: "failed_later" | "payment_refunded" };
export type HoneCheck = { readonly matched: number; readonly issues: readonly HoneIssue[]; readonly notes: readonly HoneNote[] };

export function honeCheckedEntries(entries: readonly DepositEntry[]): DepositEntry[] {
  return entries.filter((e) => { const g = depositGroup(e.type); return g === "payments" || g === "refunds"; });
}

type Compared = { issue: HoneIssueKind } | { note: HoneNote["kind"] } | null;

function compareWithHone(e: DepositEntry, what: HoneEntry["what"], record: HoneMoneyRecord | undefined, failedHere: boolean): Compared {
  if (!record) return { issue: "not_in_hone" };
  if (record.state === "payment_refunded") return what === "refund" ? { note: "payment_refunded" } : { issue: "status_differs" };
  if (record.cents === null || record.currency !== e.currency) return { issue: "cannot_compare" };
  if (record.cents !== Math.abs(e.amountCents)) return { issue: "amount_differs" };
  if (what === "failed_refund") return record.state === "failed" ? null : { issue: "status_differs" };
  if (record.state === "done" || (what === "refund" && failedHere)) return null;
  if (what === "refund" && record.state === "to_confirm") return { issue: "to_confirm" };
  const stripeAgreesItFailed = e.refundStatus === null || e.refundStatus === "failed" || e.refundStatus === "canceled";
  return what === "refund" && record.state === "failed" && stripeAgreesItFailed ? { note: "failed_later" } : { issue: "status_differs" };
}

export function checkAgainstHone(entries: readonly DepositEntry[], records: ReadonlyMap<string, HoneMoneyRecord>): HoneCheck {
  const failedRefunds = new Set(entries.filter((e) => e.type === "refund_failure" && e.sourceId).map((e) => e.sourceId));
  const issues: HoneIssue[] = [];
  const notes: HoneNote[] = [];
  let matched = 0;
  for (const e of honeCheckedEntries(entries)) {
    const record = e.sourceId === null ? undefined : records.get(e.sourceId);
    const what = depositGroup(e.type) === "payments" ? "payment" : e.type === "refund_failure" ? "failed_refund" : "refund";
    const entry = { entryId: e.id, what, stripeCents: e.amountCents, createdAt: e.createdAt } as const;
    const result = compareWithHone(e, what, record, failedRefunds.has(e.sourceId));
    if (result && "issue" in result) {
      issues.push({ ...entry, kind: result.issue, honeCents: record?.cents ?? null, honeState: record?.state ?? null });
      continue;
    }
    matched += 1;
    if (result) notes.push({ ...entry, kind: result.note });
  }
  return { matched, issues, notes };
}

export type DepositVerdict = "adds_up" | "needs_a_look" | "unresolved";

export function depositVerdict(explanation: DepositExplanation, check: HoneCheck | null): DepositVerdict {
  if (explanation.gaps.length > 0 || explanation.unresolvedCents !== 0) return "unresolved";
  return check === null || check.issues.length > 0 ? "needs_a_look" : "adds_up";
}

export function isDepositId(raw: unknown): raw is string {
  return typeof raw === "string" && /^po_[A-Za-z0-9_]{1,250}$/.test(raw);
}

export function depositHref(id: string, month: YearMonth, page = 1): string {
  return `/financials/statement/deposits/${id}?month=${month}${page > 1 ? `&page=${page}` : ""}`;
}

export function depositsHref(month: YearMonth, after: string | null = null): string {
  return `/financials/statement?view=deposits&month=${month}${after ? `&after=${after}` : ""}`;
}
