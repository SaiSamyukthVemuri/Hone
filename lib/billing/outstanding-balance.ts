import type { SettlementMethod } from "@/lib/billing/settlement-types";
import type { UnknownReason } from "@/lib/finance/statement-document";
import { taxOnRecordedFee, type RecordedTaxLine } from "@/lib/billing/tax/recorded-sale-tax";

export type OutstandingCard = {
  status: string | null;
  amountCents: number | null;
  refundStatus: string | null;
  refundAmountCents: number | null;
  providerRefundStatus?: string | null;
  currency: string | null;
};

export type OutstandingSettlement = {
  method: SettlementMethod;
  amountCents: number;
  currency?: string | null;
  taxCents?: number | null;
  taxLines?: ReadonlyArray<RecordedTaxLine>;
};

export type OutstandingInput = {
  status: string | null;
  endsAt: string;
  now: string;
  quoteCents: number | null;
  studioCurrency: string | null;
  cards: ReadonlyArray<OutstandingCard>;
  settlements: ReadonlyArray<OutstandingSettlement>;
  unprovenMoney?: ReadonlyArray<string>;
  quoteIsCurrentPrice?: boolean;
};

export type Outstanding =
  | { kind: "not_applicable" }
  | { kind: "paid" }
  | { kind: "amount_unavailable" }
  | {
      kind: "owed";
      outstandingCents: number;
      currency: string;
      quoteCents: number;
      quoteTaxCents: number;
      cardKeptCents: number;
      collectedCents: number;
    };

const COLLECTED: ReadonlySet<SettlementMethod> = new Set([
  "paid_cash",
  "paid_e_transfer",
  "paid_other_external",
]);

function cardKept(c: OutstandingCard): number | null {
  if (c.status === "pending_stripe") return null;
  if (c.status !== "succeeded") return 0;
  if (typeof c.amountCents !== "number") return null;
  const ours = c.refundStatus ?? null;
  const provider = c.providerRefundStatus ?? null;
  const KNOWN_OURS = [null, "pending_stripe", "succeeded", "failed"];
  const KNOWN_PROVIDER = [null, "pending", "requires_action", "succeeded", "failed", "canceled"];
  if (!KNOWN_OURS.includes(ours) || !KNOWN_PROVIDER.includes(provider)) return null;
  if (ours === "pending_stripe") return null;
  if (ours === "succeeded") {
    if (provider !== null && provider !== "succeeded") return null;
    if (typeof c.refundAmountCents !== "number" || c.refundAmountCents < 0) return null;
    return Math.max(0, c.amountCents - c.refundAmountCents);
  }
  if (provider !== null && provider !== "failed" && provider !== "canceled") return null;
  return Math.max(0, c.amountCents);
}

export function outstandingForAppointment(input: OutstandingInput): Outstanding {
  if (input.status !== "completed") return { kind: "not_applicable" };
  const ends = Date.parse(input.endsAt);
  const now = Date.parse(input.now);
  if (!Number.isFinite(ends) || !Number.isFinite(now) || ends > now) {
    return { kind: "not_applicable" };
  }
  if (input.settlements.some((s) => s.method === "waived")) return { kind: "paid" };
  if (typeof input.quoteCents !== "number" || input.quoteCents < 0) {
    return { kind: "amount_unavailable" };
  }
  if (input.quoteCents === 0) return { kind: "not_applicable" };
  let quoteTaxCents = 0;
  for (const s of input.settlements) {
    const tax = taxOnRecordedFee(input.quoteCents, s);
    if (tax === null) return { kind: "amount_unavailable" };
    quoteTaxCents = Math.max(quoteTaxCents, tax.taxCents);
  }

  if ((input.unprovenMoney ?? []).length > 0) return { kind: "amount_unavailable" };

  let cardKeptCents = 0;
  for (const c of input.cards) {
    const kept = cardKept(c);
    if (kept === null) return { kind: "amount_unavailable" };
    cardKeptCents += kept;
  }
  const collected = input.settlements.filter((s) => COLLECTED.has(s.method));
  const collectedCents = collected.reduce((n, s) => n + Math.max(0, s.amountCents), 0);

  const studio = input.studioCurrency ? input.studioCurrency.toLowerCase() : null;
  const seen = new Set<string>();
  for (const c of input.cards) {
    if (c.status !== "succeeded") continue;
    if (!c.currency) return { kind: "amount_unavailable" };
    seen.add(c.currency.toLowerCase());
  }
  for (const s of collected) if (s.currency) seen.add(s.currency.toLowerCase());
  if (seen.size > 1) return { kind: "amount_unavailable" };
  const only = [...seen][0] ?? null;
  if (only && studio && only !== studio) return { kind: "amount_unavailable" };

  const outstandingCents = Math.max(0, input.quoteCents + quoteTaxCents - cardKeptCents - collectedCents);
  if (outstandingCents === 0) return { kind: "paid" };
  if (input.quoteIsCurrentPrice && (input.cards.some((c) => c.status === "succeeded") || collectedCents > 0)) return { kind: "amount_unavailable" };

  const currency = only ?? studio;
  if (!currency) return { kind: "amount_unavailable" };

  return {
    kind: "owed",
    outstandingCents,
    currency: currency.toUpperCase(),
    quoteCents: input.quoteCents,
    quoteTaxCents,
    cardKeptCents,
    collectedCents,
  };
}

export type AmountUnavailableReason = UnknownReason | "refunded" | "fee_not_recorded";

export function amountUnavailableReason(input: Pick<OutstandingInput, "quoteCents" | "studioCurrency" | "cards" | "settlements" | "unprovenMoney">): AmountUnavailableReason {
  const kept = input.cards.map(cardKept);
  if ((input.unprovenMoney ?? []).length > 0 || kept.some((k) => k === null)) return "payment_unresolved";
  const charged = input.cards.filter((c) => c.status === "succeeded");
  const collected = input.settlements.filter((s) => COLLECTED.has(s.method) && s.amountCents > 0);
  const currencies = [...charged, ...collected].flatMap((m) => (m.currency ? [m.currency.toLowerCase()] : []));
  if (new Set([...currencies, ...(input.studioCurrency ? [input.studioCurrency.toLowerCase()] : [])]).size > 1) return "other_currency";
  const held = kept.reduce<number>((n, k) => n + (k ?? 0), 0) + collected.reduce((n, s) => n + s.amountCents, 0);
  const returned = charged.some((c) => c.refundStatus === "succeeded");
  if (returned && held === 0) return "refunded";
  if (typeof input.quoteCents !== "number" || input.quoteCents < 0) return held === 0 ? "no_payment_record" : "fee_not_recorded";
  const fee = input.quoteCents;
  if (charged.some((c) => !c.currency) || input.settlements.some((s) => taxOnRecordedFee(fee, s) === null)) return "unreadable_record";
  if (returned) return "refund_credit_unverified";
  return held > 0 ? "partial_payment_unverified" : "unreadable_record";
}

export type OutstandingLoad =
  | { ok: true; input: OutstandingInput }
  | { ok: false };

export function outstandingFromLoad(load: OutstandingLoad): Outstanding | { kind: "unavailable" } {
  return load.ok ? outstandingForAppointment(load.input) : { kind: "unavailable" };
}
