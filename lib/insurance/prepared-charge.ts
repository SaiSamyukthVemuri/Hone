import "server-only";
import { getAppointmentSettlements } from "@/lib/billing/appointment-settlement";
import type { AuthoritativeAmountLoad } from "@/lib/billing/authoritative-session-payment";
import { loadVisitLedger } from "@/lib/billing/visit-payments";
import { clientPaidOnBill, visitBalance, type VisitLedger } from "@/lib/billing/visit-payments-core";
import { clientParts } from "@/lib/insurance/client-part";
import { visitCopay } from "@/lib/insurance/visit-copay";
import { clientLimit, INSURANCE_UNREADABLE_ERROR, OVER_CLIENT_PART_ERROR, TAKE_CLIENT_PART_ERROR, type VisitInsurance } from "@/lib/insurance/visit-insurance";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { createClient } from "@/lib/supabase/server";

// Constraint: owedCents is the least the studio recorded for the visit, so a reduced fee is the full price too.
export async function insuredChargeRefusal(studioId: string, visitId: string, insurance: VisitInsurance, charge: { cents: number; owedCents: number; stillOwed: boolean }): Promise<string | null> {
  if (!insurance) return null;
  if (insurance === "unreadable") return INSURANCE_UNREADABLE_ERROR;
  if (!charge.stillOwed) return TAKE_CLIENT_PART_ERROR;
  const parts = await clientParts(await createClient(), studioId, [visitId]);
  if (!parts) return INSURANCE_UNREADABLE_ERROR;
  const limit = clientLimit(insurance, parts.get(visitId), { openCents: charge.owedCents, paidCents: 0 });
  return limit !== null && charge.cents > limit ? OVER_CLIENT_PART_ERROR : null;
}

export type BillRefusal = "insurance_unreadable" | "over_client_part" | null;

// Security: the visit's bill takes no more from the client than the client's part, whatever the form sent.
export async function insuredBillRefusal(studioId: string, visitId: string, insurance: VisitInsurance, cents: number, ledger: VisitLedger): Promise<BillRefusal> {
  if (!insurance) return null;
  if (insurance === "unreadable") return "insurance_unreadable";
  const [parts, settlements] = await Promise.all([createClient().then((db) => clientParts(db, studioId, [visitId])), getAppointmentSettlements(studioId, [visitId], true)]);
  if (!parts || !settlements.ok) return "insurance_unreadable";
  const before = settlements.byAppointmentId.get(visitId);
  const { receivedCents, pendingCents } = clientPaidOnBill(ledger);
  const part = parts.get(visitId);
  const limit = clientLimit(insurance, typeof part === "number" ? Math.max(0, part - pendingCents) : part, {
    openCents: visitBalance(ledger)?.owedCents ?? 0,
    paidCents: receivedCents + pendingCents + (before?.method.startsWith("paid_") ? before.amountCents : 0),
  });
  return limit !== null && cents > limit ? "over_client_part" : null;
}

// Security: insurance may have been added after a charge was prepared, so it is checked again before the card.
export async function preparedChargeRefusal(studioId: string, attemptId: string, priced: AuthoritativeAmountLoad | null, viewerIsOwner: boolean): Promise<string | null> {
  const { data, error } = await createAdminClient().from("payment_charge_attempts").select("status, appointment_id, visit_bill_id, amount_cents, subtotal_cents").eq("id", attemptId).eq("studio_id", studioId).maybeSingle();
  if (error) return INSURANCE_UNREADABLE_ERROR;
  const row = data as { status?: string | null; appointment_id?: string | null; visit_bill_id?: string | null; amount_cents?: number | null; subtotal_cents?: number | null } | null;
  const visitId = row?.appointment_id ?? (priced?.ok ? priced.appointmentId : null);
  // Constraint: a charge that was already sent is only looked up again, never refused here.
  if (!row || row.status !== "ready" || !visitId) return null;
  const insurance = await visitCopay(studioId, visitId);
  if (!insurance) return null;
  if (row.visit_bill_id) {
    const load = await loadVisitLedger(studioId, visitId);
    const refused = load.ok ? await insuredBillRefusal(studioId, visitId, insurance, row.amount_cents ?? Number.MAX_SAFE_INTEGER, load.ledger) : "insurance_unreadable";
    return refused === "over_client_part" ? OVER_CLIENT_PART_ERROR : refused ? INSURANCE_UNREADABLE_ERROR : null;
  }
  const settlements = await getAppointmentSettlements(studioId, [visitId], viewerIsOwner);
  if (!settlements.ok) return INSURANCE_UNREADABLE_ERROR;
  const owed = settlements.byAppointmentId.get(visitId);
  const booked = priced?.ok && priced.result.kind === "resolved" ? priced.result.amountCents : 0;
  return insuredChargeRefusal(studioId, visitId, insurance, {
    cents: row.subtotal_cents ?? row.amount_cents ?? Number.MAX_SAFE_INTEGER,
    owedCents: Math.min(booked, owed?.amountCents ?? booked),
    stillOwed: owed?.method === "still_owes",
  });
}
