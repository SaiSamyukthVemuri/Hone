import "server-only";
import { readRecordedTaxLines, taxOnRecordedFee, type RecordedTax } from "@/lib/billing/tax/recorded-sale-tax";
import type { AppointmentSettlement } from "@/lib/billing/settlement-types";
import { createClient } from "@/lib/supabase/server";

export async function readSettledFeeTax(studioId: string, settlement: AppointmentSettlement | null): Promise<RecordedTax | null> {
  if (!settlement || typeof settlement.subtotalCents !== "number" || settlement.quotedAmountCents === null) return null;
  const lines = await readRecordedTaxLines(await createClient(), studioId, "settlement", [settlement.id]);
  if (!lines.ok) return null;
  return taxOnRecordedFee(settlement.quotedAmountCents, { taxCents: settlement.amountCents - settlement.subtotalCents, taxLines: lines.bySale.get(settlement.id) });
}
