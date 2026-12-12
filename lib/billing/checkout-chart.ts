import "server-only";
import { createClient } from "@/lib/supabase/server";
import { mapSessionCommandError } from "@/lib/sessions/session-command-errors";

export type CheckoutChartResult =
  | { ok: true; sessionId: string; created: boolean }
  | { ok: false; reason: string };

const CHARTABLE = new Set(["electrolysis", "laser"]);
const COALESCE_MINUTES = 90;

export const CHECKOUT_CHART_REFUSED =
  "A card charge for this visit needs its chart, and the chart could not be opened from checkout. Open this appointment's chart, then take payment.";

export async function ensureCheckoutChart(args: {
  studioId: string;
  practitionerId: string;
  appointmentId: string;
}): Promise<CheckoutChartResult> {
  const supabase = await createClient();
  const { data: appt, error } = await supabase
    .from("appointments")
    .select("id, studio_id, client_id, practitioner_id, status, service:services(modality)")
    .eq("studio_id", args.studioId)
    .eq("id", args.appointmentId)
    .maybeSingle();
  if (error || !appt) return { ok: false, reason: CHECKOUT_CHART_REFUSED };

  const row = appt as {
    client_id: string | null;
    practitioner_id: string | null;
    status: string | null;
    service?: { modality?: string | null } | Array<{ modality?: string | null }> | null;
  };
  const svc = Array.isArray(row.service) ? row.service[0] : row.service;
  const modality = svc?.modality ?? null;
  // Constraint: only the visit's own practitioner opens its chart.
  if (
    row.status !== "completed" ||
    !row.client_id ||
    !row.practitioner_id ||
    row.practitioner_id !== args.practitionerId ||
    !modality ||
    !CHARTABLE.has(modality)
  ) {
    return { ok: false, reason: CHECKOUT_CHART_REFUSED };
  }

  const existing = await supabase
    .from("sessions")
    .select("id")
    .eq("studio_id", args.studioId)
    .eq("appointment_id", args.appointmentId)
    .is("deleted_at", null)
    .order("started_at", { ascending: false, nullsFirst: false })
    .limit(1)
    .maybeSingle();
  if (existing.error) return { ok: false, reason: CHECKOUT_CHART_REFUSED };
  if (existing.data) return { ok: true, sessionId: existing.data.id as string, created: false };

  // Constraint: start_session holds the per-visit advisory lock, so a double tap reuses one chart.
  const { data: rows, error: startErr } = await supabase.rpc("start_session", {
    p_client_id: row.client_id,
    p_modality: modality,
    p_appointment_id: args.appointmentId,
    p_coalesce_minutes: COALESCE_MINUTES,
    p_studio_id: args.studioId,
  });
  if (startErr) {
    return { ok: false, reason: `${CHECKOUT_CHART_REFUSED} (${mapSessionCommandError(startErr)})` };
  }
  const started = (Array.isArray(rows) ? rows[0] : rows) as { session_id?: string; reused?: boolean } | null | undefined;
  if (!started?.session_id) return { ok: false, reason: CHECKOUT_CHART_REFUSED };

  const linked = await supabase
    .from("sessions")
    .select("appointment_id")
    .eq("id", started.session_id)
    .eq("studio_id", args.studioId)
    .maybeSingle();
  if (linked.error || linked.data?.appointment_id !== args.appointmentId) {
    return { ok: false, reason: CHECKOUT_CHART_REFUSED };
  }
  return { ok: true, sessionId: started.session_id, created: started.reused !== true };
}
