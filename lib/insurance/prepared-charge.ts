import "server-only";
import { getAppointmentSettlements } from "@/lib/billing/appointment-settlement";
import type { AuthoritativeAmountLoad } from "@/lib/billing/authoritative-session-payment";
import { clientParts } from "@/lib/insurance/client-part";
import { visitCopay } from "@/lib/insurance/visit-copay";
import { INSURANCE_UNREADABLE_ERROR, insuredCardRefusal, type VisitInsurance } from "@/lib/insurance/visit-insurance";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { createClient } from "@/lib/supabase/server";

type Charge = { cents: number; bookedCents: number; stillOwed: boolean };

export async function insuredChargeRefusal(studioId: string, visitId: string, insurance: VisitInsurance, charge: Charge): Promise<string | null> {
  if (!insurance || insurance === "unreadable" || !charge.stillOwed || charge.cents < charge.bookedCents) return insuredCardRefusal(insurance, charge);
  const parts = await clientParts(await createClient(), studioId, [visitId]);
  if (!parts) return INSURANCE_UNREADABLE_ERROR;
  const part = parts.has(visitId) ? parts.get(visitId) : charge.cents;
  return insuredCardRefusal(insurance, { ...charge, clientOwes: typeof part === "number" ? part : null });
}

// Security: insurance may have been added after a charge was prepared, so it is checked again before the card.
export async function preparedChargeRefusal(studioId: string, attemptId: string, priced: AuthoritativeAmountLoad | null, viewerIsOwner: boolean): Promise<string | null> {
  const { data, error } = await createAdminClient().from("payment_charge_attempts").select("status, appointment_id, visit_bill_id, amount_cents, subtotal_cents").eq("id", attemptId).eq("studio_id", studioId).maybeSingle();
  if (error) return INSURANCE_UNREADABLE_ERROR;
  const row = data as { status?: string | null; appointment_id?: string | null; visit_bill_id?: string | null; amount_cents?: number | null; subtotal_cents?: number | null } | null;
  const visitId = row?.appointment_id ?? (priced?.ok ? priced.appointmentId : null);
  // Constraint: a charge that was already sent is only looked up again, never refused here.
  if (!row || row.status !== "ready" || row.visit_bill_id || !visitId) return null;
  const insurance = await visitCopay(studioId, visitId);
  if (!insurance) return null;
  const settlements = await getAppointmentSettlements(studioId, [visitId], viewerIsOwner);
  return insuredChargeRefusal(studioId, visitId, insurance, {
    cents: row.subtotal_cents ?? row.amount_cents ?? Number.MAX_SAFE_INTEGER,
    bookedCents: priced?.ok && priced.result.kind === "resolved" ? priced.result.amountCents : 0,
    stillOwed: settlements.ok && settlements.byAppointmentId.get(visitId)?.method === "still_owes",
  });
}
