import type { AppointmentFact } from "@/lib/practice-finance/profitability";
import { buildStripeFeeBook, NO_STRIPE_FEES, type CardPayment, type StripeFeeBook, type StripeRecord } from "@/lib/practice-finance/stripe-fees";

import { TODAY, type SyntheticVisit } from "./synthetic";

// Made-up Stripe records for the preview. Hone never works a fee out from a rate; Stripe states each one.
export function syntheticFees(visits: readonly SyntheticVisit[], activity: readonly AppointmentFact[], from: string | null, honeFee = false): StripeFeeBook {
  if (!from) return NO_STRIPE_FEES;
  const paid = [
    ...visits.filter((v) => v.method === "card").map((v) => ({ id: v.id, date: v.date, at: v.startsAt, cents: v.cents, refund: v.refund })),
    ...activity.filter((a) => a.feeChargedCents > 0).map((a) => ({ id: a.id, date: a.localDate, at: a.startsAt, cents: a.feeChargedCents, refund: 0 })),
  ].sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
  const base = { type: "charge", category: "charge", currency: "cad", feeTaxCents: 0, applicationFeeCents: 0, otherFeeCents: 0 };
  const hone = (cents: number) => (honeFee ? Math.round(cents * 0.005) : 0);
  const newest = paid[paid.length - 1]?.id;
  const records: StripeRecord[] = paid.flatMap((p) => p.id === newest ? [] : [
    { ...base, id: `txn_${p.id}`, sourceId: `ch_${p.id}`, paymentIntentId: `pi_${p.id}`, chargeId: `ch_${p.id}`, createdAt: p.at, amountCents: p.cents, stripeFeeCents: Math.round(p.cents * 0.029) + 30, applicationFeeCents: hone(p.cents) },
    ...(p.refund ? [{ ...base, type: "refund", category: "refund", id: `txn_r_${p.id}`, sourceId: `re_${p.id}`, paymentIntentId: `pi_${p.id}`, chargeId: `ch_${p.id}`, createdAt: p.at, amountCents: -p.refund, stripeFeeCents: 0 }] : []),
    ...(p.refund && honeFee ? [{ ...base, type: "adjustment", category: "fee", id: `txn_f_${p.id}`, sourceId: `ch_${p.id}`, paymentIntentId: `pi_${p.id}`, chargeId: `ch_${p.id}`, createdAt: p.at, amountCents: hone(p.refund), stripeFeeCents: 0 }] : []),
  ]);
  const payments: CardPayment[] = paid.map((p) => ({ id: p.id, visitDate: p.date, paymentIntentId: `pi_${p.id}`, chargeId: `ch_${p.id}`, amountCents: p.cents }));
  return buildStripeFeeBook({ from, records, payments, localDate: (t) => t.slice(0, 10), read: { checkedAt: `${TODAY}T15:00:00Z`, through: TODAY, complete: true, failed: false } });
}
