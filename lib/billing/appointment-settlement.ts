import "server-only";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { resolveAuthoritativeSessionPaymentAmount } from "@/lib/billing/session-payment-amount";
import { todayInTz } from "@/lib/booking/tz";
import {
  isSettlementMethod,
  type AppointmentSettlement,
  type SettlementMethod,
} from "@/lib/billing/settlement-types";

export type AppointmentSettlementLoad =
  | { ok: true; byAppointmentId: Map<string, AppointmentSettlement> }
  | { ok: false };

type Row = {
  id: string;
  appointment_id: string;
  method: string;
  amount_cents: number;
  quoted_amount_cents: number | null;
  subtotal_cents: number | null;
  currency?: string | null;
  recorded_at: string;
  supersedes_id: string | null;
};

// Constraint: non-owners get zero rows with no error under RLS; do not read that as no settlement.
export async function getAppointmentSettlements(
  studioId: string,
  appointmentIds: ReadonlyArray<string>,
  viewerIsOwner: boolean,
): Promise<AppointmentSettlementLoad> {
  const byAppointmentId = new Map<string, AppointmentSettlement>();
  if (!viewerIsOwner) return { ok: false };
  const ids = [...new Set(appointmentIds)].filter(Boolean);
  if (ids.length === 0) return { ok: true, byAppointmentId };

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("appointment_settlements")
    .select(
      "id, appointment_id, method, amount_cents, quoted_amount_cents, subtotal_cents, currency, recorded_at, supersedes_id",
    )
    .eq("studio_id", studioId)
    .is("superseded_at", null)
    .in("appointment_id", ids);

  if (error) return { ok: false };

  for (const r of (data ?? []) as Row[]) {
    if (!isSettlementMethod(r.method)) continue;
    byAppointmentId.set(r.appointment_id, {
      id: r.id,
      appointmentId: r.appointment_id,
      method: r.method,
      amountCents: r.amount_cents,
      quotedAmountCents: r.quoted_amount_cents,
      subtotalCents: r.subtotal_cents,
      currency: r.currency ?? null,
      recordedAt: r.recorded_at,
      supersedesId: r.supersedes_id,
    });
  }
  return { ok: true, byAppointmentId };
}

export function settlementIsOutranked(
  method: SettlementMethod,
  hasHoneVerifiedMoney: boolean,
): boolean {
  return hasHoneVerifiedMoney && method === "still_owes";
}

export async function resolveAppointmentQuotedAmountCents(
  studioId: string,
  appointmentId: string,
  studioTimezone: string,
  viewerIsOwner: boolean,
): Promise<number | null> {
  if (viewerIsOwner !== true) return null;
  const supabase = await createClient();
  const { data: appt, error: apptError } = await supabase
    .from("appointments")
    .select("id, client_id, duration_minutes, service:services(name, price_cents)")
    .eq("studio_id", studioId)
    .eq("id", appointmentId)
    .maybeSingle();
  if (apptError || !appt) return null;

  const svcEmbed = (appt as { service?: unknown }).service;
  const svc = (Array.isArray(svcEmbed) ? svcEmbed[0] : svcEmbed) as
    | { name?: string | null; price_cents?: number | null }
    | null;
  if (!svc?.name) return null;

  const clientId = (appt as { client_id: string | null }).client_id;
  // Security: service-role read; studio and client come from the RLS-scoped rows above, never from arguments.
  const { data: pricingRows, error: pricingError } = clientId
    ? await createAdminClient()
        .from("client_pricing")
        .select("service_name, price_cents, notes, effective_from")
        .eq("studio_id", studioId)
        .eq("client_id", clientId)
    : { data: [] as never[], error: null };
  if (pricingError) return null;

  const result = resolveAuthoritativeSessionPaymentAmount({
    service: { name: svc.name, price_cents: svc.price_cents ?? null },
    appointmentDurationMinutes:
      (appt as { duration_minutes: number | null }).duration_minutes ?? null,
    customPricing: (pricingRows ?? []) as Array<{
      service_name: string;
      price_cents: number;
      notes: string | null;
      effective_from: string;
    }>,
    today: todayInTz(studioTimezone),
  });

  if (result.kind === "resolved") return result.amountCents;
  if (result.kind === "free") return 0;
  return null;
}
