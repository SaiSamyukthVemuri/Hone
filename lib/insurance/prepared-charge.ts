import "server-only";
import { getAppointmentSettlements } from "@/lib/billing/appointment-settlement";
import type { AuthoritativeAmountLoad } from "@/lib/billing/authoritative-session-payment";
import { visitCopay } from "@/lib/insurance/visit-copay";
import { INSURANCE_UNREADABLE_ERROR, insuredCardRefusal } from "@/lib/insurance/visit-insurance";
import { createAdminClient } from "@/lib/supabase/admin-server";

// Security: insurance may have been added after a charge was prepared, so it is checked again before the card.
export async function preparedChargeRefusal(studioId: string, attemptId: string, priced: AuthoritativeAmountLoad | null, viewerIsOwner: boolean): Promise<string | null> {
  const { data, error } = await createAdminClient().from("payment_charge_attempts").select("appointment_id, visit_bill_id, amount_cents, subtotal_cents").eq("id", attemptId).eq("studio_id", studioId).maybeSingle();
  if (error) return INSURANCE_UNREADABLE_ERROR;
  const row = data as { appointment_id?: string | null; visit_bill_id?: string | null; amount_cents?: number | null; subtotal_cents?: number | null } | null;
  const visitId = row?.appointment_id ?? (priced?.ok ? priced.appointmentId : null);
  if (!row || row.visit_bill_id || !visitId) return null;
  const insurance = await visitCopay(studioId, visitId);
  if (!insurance) return null;
  const settlements = await getAppointmentSettlements(studioId, [visitId], viewerIsOwner);
  return insuredCardRefusal(insurance, {
    cents: row.subtotal_cents ?? row.amount_cents ?? Number.MAX_SAFE_INTEGER,
    bookedCents: priced?.ok && priced.result.kind === "resolved" ? priced.result.amountCents : 0,
    stillOwed: settlements.ok && settlements.byAppointmentId.get(visitId)?.method === "still_owes",
  });
}
