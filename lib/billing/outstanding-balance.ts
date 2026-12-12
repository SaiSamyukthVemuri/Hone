import type { SettlementMethod } from "@/lib/billing/settlement-types";
import { divRoundHalfUp } from "@/lib/billing/tax/engine";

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
  taxRateMilliPct?: number | null;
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
  if (input.settlements.some((s) => (s.taxCents ?? 0) > 0 && typeof s.taxRateMilliPct !== "number")) {
    return { kind: "amount_unavailable" };
  }
  const rate = input.settlements.find((s) => typeof s.taxRateMilliPct === "number")?.taxRateMilliPct ?? null;
  if (rate !== null && (!Number.isSafeInteger(rate) || rate < 0)) return { kind: "amount_unavailable" };
  const quoteTaxCents = rate === null ? 0 : Number(divRoundHalfUp(BigInt(input.quoteCents) * BigInt(rate), 100000n));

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

export type OutstandingLoad =
  | { ok: true; input: OutstandingInput }
  | { ok: false };

export function outstandingFromLoad(load: OutstandingLoad): Outstanding | { kind: "unavailable" } {
  return load.ok ? outstandingForAppointment(load.input) : { kind: "unavailable" };
}
