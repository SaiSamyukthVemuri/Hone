import "server-only";
import { settledPayment, type SettledPayment } from "@/lib/billing/part-paid";
import { getStudioPaymentJurisdiction } from "@/lib/billing/payment-jurisdiction-server";
import { settlementCoverage } from "@/lib/billing/settlement-coverage";
import { readRecordedTaxLines, taxOnRecordedFee, type RecordedTax } from "@/lib/billing/tax/recorded-sale-tax";
import { isExternallyCollected, type AppointmentSettlement } from "@/lib/billing/settlement-types";
import { createClient } from "@/lib/supabase/server";

async function readSettledFeeTaxes(studioId: string, settlements: readonly AppointmentSettlement[]): Promise<Map<string, RecordedTax>> {
  const taxed = settlements.filter((s) => typeof s.subtotalCents === "number" && s.quotedAmountCents !== null);
  const out = new Map<string, RecordedTax>();
  if (taxed.length === 0) return out;
  const lines = await readRecordedTaxLines(await createClient(), studioId, "settlement", taxed.map((s) => s.id));
  if (!lines.ok) return out;
  for (const s of taxed) {
    const tax = taxOnRecordedFee(s.quotedAmountCents as number, { taxCents: s.amountCents - (s.subtotalCents as number), taxLines: lines.bySale.get(s.id) });
    if (tax) out.set(s.id, tax);
  }
  return out;
}

export async function readSettledFeeTax(studioId: string, settlement: AppointmentSettlement | null): Promise<RecordedTax | null> {
  if (!settlement) return null;
  return (await readSettledFeeTaxes(studioId, [settlement])).get(settlement.id) ?? null;
}

export async function readSettledPayments(studioId: string, settlements: readonly AppointmentSettlement[]): Promise<Map<string, SettledPayment>> {
  const collected = settlements.filter((s) => isExternallyCollected(s.method));
  if (collected.length === 0) return new Map();
  const part = collected.filter((s) => settlementCoverage(s.method, s.amountCents, s.quotedAmountCents, s.subtotalCents).kind === "part");
  const [taxes, jurisdiction] = await Promise.all([readSettledFeeTaxes(studioId, part), collected.some((s) => s.currency) ? getStudioPaymentJurisdiction(studioId) : null]);
  return new Map(collected.map((s) => [s.appointmentId, settledPayment({
    ...s,
    feeTax: taxes.get(s.id) ?? null,
    otherCurrency: settledInOtherCurrency(s.currency, jurisdiction?.ok ? jurisdiction.jurisdiction.currency : null),
  })]));
}

export function settledInOtherCurrency(settled: string | null | undefined, studio: string | null): boolean {
  return Boolean(settled && studio && settled.toLowerCase() !== studio.toLowerCase());
}
