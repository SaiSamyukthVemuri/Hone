import { UNKNOWN_REASON_COPY, type StatementDocument } from "@/lib/finance/statement-document";
import type { StatementBucket, StatementKind } from "@/lib/finance/statement";
import { statementMoneySummary, type VisitMoneySummary } from "@/lib/billing/visit-money";
import { STATEMENT_METHOD_LABELS } from "@/lib/finance/statement-copy";

const COLLECTED: readonly StatementKind[] = ["collected_card_session", "collected_card_fee", "collected_cash", "collected_e_transfer", "collected_other_external"];

export type MethodShare = { kind: StatementKind; label: string; cents: number };

function collectionMethod(kind: StatementKind, basis: "paid" | "gross"): StatementKind {
  if (basis === "gross" && kind === "refunded_card_session") return "collected_card_session";
  if (basis === "gross" && kind === "refunded_card_fee") return "collected_card_fee";
  return kind;
}

export function methodBreakdown(doc: Pick<StatementDocument, "visits" | "feeItems" | "totals">, basis: "paid" | "gross" = "paid"): MethodShare[] | null {
  const byKind = new Map<StatementKind, number>();
  for (const row of [...doc.visits, ...doc.feeItems]) {
    for (const l of row.lines) {
      const kind = collectionMethod(l.kind, basis);
      if (!COLLECTED.includes(kind) || l.cents === null) continue;
      byKind.set(kind, (byKind.get(kind) ?? 0) + l.cents);
    }
  }
  const shares = COLLECTED.filter((k) => (byKind.get(k) ?? 0) > 0).map((k) => ({ kind: k, label: STATEMENT_METHOD_LABELS[k as keyof typeof STATEMENT_METHOD_LABELS], cents: byKind.get(k) as number }));
  const sum = shares.reduce((n, s) => n + s.cents, 0);
  const total = basis === "gross" ? doc.totals.originalPaidCents : doc.totals.paidCents;
  return shares.length > 0 && sum === total ? shares : null;
}

type BucketMoney = Pick<StatementBucket, "kinds" | "collectedCents">;

export function paymentsToCheck({ kinds }: Pick<StatementBucket, "kinds">): number {
  return kinds.unresolved.count + kinds.unreadable.count + kinds.other_currency.count;
}

export const paymentsToCheckText = (n: number) => `${n} ${n === 1 ? "payment or refund" : "payments or refunds"} to check, left out`;

// Constraint: collectedCents leaves out payments refunded in full, so they are added back to get gross.
export function bucketMoneySummary({ kinds, collectedCents }: BucketMoney): VisitMoneySummary {
  const partRefunds = kinds.refunded_partial.cents;
  const refunds = kinds.refunded_card_session.cents + kinds.refunded_card_fee.cents + partRefunds;
  return statementMoneySummary({ paidCents: collectedCents, refundedCents: refunds }, partRefunds, 0);
}

export function bucketMethodBreakdown(bucket: BucketMoney): MethodShare[] | null {
  const byKind = new Map<StatementKind, number>();
  for (const [k, { cents }] of Object.entries(bucket.kinds) as [StatementKind, { cents: number }][]) {
    const kind = collectionMethod(k, "gross");
    if (COLLECTED.includes(kind)) byKind.set(kind, (byKind.get(kind) ?? 0) + cents);
  }
  const shares = COLLECTED.filter((k) => (byKind.get(k) ?? 0) > 0).map((k) => ({ kind: k, label: STATEMENT_METHOD_LABELS[k as keyof typeof STATEMENT_METHOD_LABELS], cents: byKind.get(k) as number }));
  const sum = shares.reduce((n, x) => n + x.cents, 0);
  return shares.length > 0 && sum === bucketMoneySummary(bucket).collectedCents ? shares : null;
}

export function visitCollectedCents(lines: readonly { kind: StatementKind; cents: number | null }[]): number | null {
  let sum = 0;
  let any = false;
  for (const l of lines) {
    if (!COLLECTED.includes(l.kind) || l.cents === null) continue;
    sum += l.cents;
    any = true;
  }
  return any ? sum : null;
}

export type PillTone = "success" | "warning" | "neutral";
export type VisitStatus = { label: string; tone: PillTone; reason?: string };
const PART_SETTLED = "Part settled; the rest is not confirmed";
export function studioVisitStatus(lines: readonly { kind: StatementKind; cents: number | null }[], quoteCents: number | null = null): VisitStatus {
  const kinds = new Set(lines.map((l) => l.kind));
  if (kinds.has("unresolved")) return { label: "Unresolved", tone: "warning", reason: UNKNOWN_REASON_COPY.payment_unresolved };
  if (kinds.has("refunded_partial")) {
    const returned = lines.reduce((n, l) => (l.kind === "refunded_partial" && l.cents !== null ? n + l.cents : n), 0);
    const received = visitCollectedCents(lines);
    return { label: received !== null && received > 0 && returned >= received ? "Fully refunded" : "Partially refunded", tone: "neutral" };
  }
  const collected = visitCollectedCents(lines);
  if (collected !== null) {
    const waived = lines.reduce((n, l) => (l.kind === "waived" && l.cents !== null ? n + l.cents : n), 0);
    const cardSessions = lines.filter((l) => l.kind === "collected_card_session" && l.cents !== null);
    const others = lines.filter((l) => COLLECTED.includes(l.kind) && l.kind !== "collected_card_session" && l.cents !== null);
    const price = quoteCents !== null ? quoteCents : cardSessions.length === 1 && others.length === 0 ? (cardSessions[0].cents as number) : null;
    if (collected === 0 && waived === 0) return price === 0 ? { label: "No charge", tone: "neutral" } : { label: "Payment not confirmed", tone: "warning" };
    if (kinds.has("still_owes_note")) return { label: "Payment recorded", tone: "neutral" };
    if (price === null) return { label: "Payment recorded", tone: "neutral" };
    if (collected + waived < price) return { label: "Payment not confirmed", tone: "warning", reason: PART_SETTLED };
    return { label: "Paid", tone: "success" };
  }
  if (kinds.has("refunded_card_session") || kinds.has("refunded_card_fee")) return { label: "Refunded in full", tone: "neutral" };
  if (kinds.has("waived")) return { label: "Waived", tone: "neutral" };
  if (kinds.has("still_owes_note")) return { label: "Marked still owing", tone: "warning" };
  return { label: "Unresolved", tone: "warning" };
}

export function documentVisitTone(state: "paid" | "unknown" | "confirmed_unpaid" | "adjusted" | "no_charge"): PillTone {
  return state === "paid" ? "success" : state === "unknown" || state === "confirmed_unpaid" ? "warning" : "neutral";
}

export const SHORT_METHOD_LABEL: Partial<Record<StatementKind, string>> = {
  collected_card_session: "Card",
  collected_card_fee: "Card fees",
  collected_cash: "Cash",
  collected_e_transfer: "E-transfer",
  collected_other_external: "Other",
};
