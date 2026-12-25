import "server-only";

import { partPaid, type PartPaid } from "@/lib/billing/part-paid";
import { waitingForInsurer } from "@/lib/insurance/waiting";
import { dbErrorCode } from "@/lib/logging/error-class";
import { createAdminClient } from "@/lib/supabase/admin-server";

export type PortalPartPaidVisit = {
  id: string;
  startsAt: string;
  serviceName: string | null;
  currency: string;
  money: (PartPaid & { nothingConfirmed: boolean }) | null;
};

type Row = {
  appointment_id: string;
  starts_at: string;
  service_name: string | null;
  currency: string;
  amounts_known: boolean;
  total_cents: number | null;
  owed_cents: number | null;
  returned_cents: number | null;
  unconfirmed_cents: number | null;
};

// Constraint: money no one has confirmed is shown beside the balance and is never part of what was paid.
function visitMoney(row: Row): PortalPartPaidVisit["money"] {
  if (!row.amounts_known || row.total_cents === null || row.owed_cents === null) return null;
  const amounts = {
    totalCents: row.total_cents, owedCents: row.owed_cents,
    returnedCents: row.returned_cents ?? 0, unconfirmedCents: row.unconfirmed_cents ?? 0,
  };
  const part = partPaid(amounts);
  if (part) return { ...part, nothingConfirmed: false };
  return { ...amounts, paidCents: row.total_cents - row.owed_cents, waivedCents: 0, nothingConfirmed: true };
}

// Security: the studio and client come only from the portal session; SQL returns only that client's visits.
export async function listPortalPartPaidVisits(session: { studioId: string; clientId: string }): Promise<PortalPartPaidVisit[] | null> {
  const admin = createAdminClient();
  const { data, error } = await admin.rpc("list_client_part_paid_visits", {
    p_studio_id: session.studioId, p_client_id: session.clientId,
  });
  if (error) {
    console.error(JSON.stringify({ event: "portal_part_paid_read_failed", code: dbErrorCode(error) }));
    return null;
  }
  const rows = (data ?? []) as Row[];
  // Constraint: a balance that waits for an insurer is never shown, and an unreadable answer shows none.
  const waiting = (await waitingForInsurer(admin, session.studioId, rows.map((row) => row.appointment_id))) as ReadonlySet<string> | null;
  if (!waiting) return null;
  return rows.filter((row) => !waiting.has(row.appointment_id)).map((row) => ({
    id: row.appointment_id, startsAt: row.starts_at, serviceName: row.service_name, currency: row.currency, money: visitMoney(row),
  }));
}
