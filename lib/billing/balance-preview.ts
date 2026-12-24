import "server-only";
import { getAppointmentSettlements } from "@/lib/billing/appointment-settlement";
import { readCorrectedOpenings } from "@/lib/billing/opening-payment";
import { settledPayment } from "@/lib/billing/part-paid";
import { getStudioPaymentJurisdiction } from "@/lib/billing/payment-jurisdiction-server";
import { readSettledFeeTax, settledInOtherCurrency } from "@/lib/billing/settled-fee-tax";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { createClient } from "@/lib/supabase/server";
import { isExternallyCollected } from "@/lib/billing/settlement-types";
import type { EarlierCardPayment, ExternalMethod, LedgerBill } from "@/lib/billing/visit-payments-core";

// A Stripe TEST payment is no money once the studio takes live cards, as in the database.
const keptByCard = (c: EarlierCardPayment) => !(c.test === true && inferStripeLivemode()) && (c.refundStatus !== "succeeded" || (c.refundAmountCents ?? 0) < c.amountCents);

// What the balance bill of a part-paid visit will say. ensure_visit_balance_bill (0622) works the same amounts out again
// and refuses any other balance, so this only decides what the owner is shown.
export async function readBalancePreview(studioId: string, appointmentId: string, earlier: readonly EarlierCardPayment[]): Promise<{ ok: true; bill: LedgerBill | null } | { ok: false }> {
  const none = { ok: true, bill: null } as const;
  const load = await getAppointmentSettlements(studioId, [appointmentId], true);
  if (!load.ok) return { ok: false };
  const s = load.byAppointmentId.get(appointmentId);
  if (!s || !isExternallyCollected(s.method) || earlier.some(keptByCard)) return none;
  const [feeTax, jurisdiction] = await Promise.all([readSettledFeeTax(studioId, s), getStudioPaymentJurisdiction(studioId)]);
  if (!jurisdiction.ok) return none;
  const { currency } = jurisdiction.jurisdiction;
  const payment = settledPayment({ ...s, feeTax, otherCurrency: settledInOtherCurrency(s.currency, currency) });
  if (payment.kind !== "part" && payment.kind !== "nothing_paid") return none;
  const totalCents = payment.kind === "part" ? payment.partPaid.owedCents : payment.totalCents;
  const paidTaxCents = s.subtotalCents === null ? 0 : s.amountCents - s.subtotalCents;
  const corrected = await readCorrectedOpenings(await createClient(), studioId, appointmentId);
  if (!corrected) return { ok: false };
  const taxCents = feeTax ? feeTax.taxCents - paidTaxCents : 0;
  if (taxCents < 0) return none;
  return {
    ok: true,
    bill: {
      id: "", unsaved: true, totalCents, currency, createdAt: s.recordedAt, referenceFeeCents: null, feeAdjustmentReason: null,
      opening: { id: s.id, method: s.method as ExternalMethod, amountCents: s.amountCents, at: s.recordedAt, taxCents: paidTaxCents, ...(corrected.length > 0 ? { corrected } : {}) },
      ...(feeTax ? { tax: { saleTotalCents: totalCents, saleTaxCents: taxCents, liveTotalCents: totalCents, liveTaxCents: taxCents, label: feeTax.lines.length === 1 ? feeTax.lines[0].label : null } } : {}),
    },
  };
}
