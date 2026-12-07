import "server-only";

import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { todayInTz } from "@/lib/booking/tz";
import {
  resolveAuthoritativeSessionPaymentAmount,
  type SessionPaymentAmountResult,
} from "@/lib/billing/session-payment-amount";

export type AuthoritativeAmountContext = {
  result: SessionPaymentAmountResult;
  appointmentId: string | null;
};

export type AuthoritativeAmountLoadFailure =
  | { kind: "owner_only" }
  | { kind: "session_not_found" }
  | { kind: "no_linked_appointment" }
  | { kind: "appointment_lineage_mismatch" }
  // Review 3777890267. A database READ FAILURE is not an empty result.
  //
  // Every read below used to destructure `data` only, so a failed query was
  // indistinguishable from "no rows". For client_pricing that was money-moving
  // and fail-OPEN: a client with two conflicting current custom prices should
  // resolve to `ambiguous_custom_pricing` and BLOCK, but if that SELECT failed,
  // `pricingRows ?? []` became an empty pricing set, the resolver fell back to
  // the positive menu price, and the result was a confident `resolved` that
  // authorized charging a stale prepared attempt.
  //
  // `stage` is for logs and tests only; it never reaches the practitioner and
  // never carries a Postgres/PostgREST payload.
  | {
      kind: "read_failed";
      stage: "session" | "appointment" | "client_pricing";
    };

export type AuthoritativeAmountLoad =
  | ({ ok: true } & AuthoritativeAmountContext)
  | { ok: false; failure: AuthoritativeAmountLoadFailure };

export async function getAuthoritativeSessionPaymentAmount(args: {
  studioId: string;
  sessionId: string;
  studioTimezone: string;
  viewerIsOwner: boolean;
}): Promise<AuthoritativeAmountLoad> {
  if (args.viewerIsOwner !== true) return { ok: false, failure: { kind: "owner_only" } };
  const supabase = await createClient();

  const { data: sessionRow, error: sessionError } = await supabase
    .from("sessions")
    .select("id, client_id, appointment_id, deleted_at")
    .eq("id", args.sessionId)
    .eq("studio_id", args.studioId)
    .is("deleted_at", null)
    .maybeSingle();
  if (sessionError) {
    return { ok: false, failure: { kind: "read_failed", stage: "session" } };
  }
  if (!sessionRow) return { ok: false, failure: { kind: "session_not_found" } };

  const appointmentId = (sessionRow.appointment_id as string | null) ?? null;
  if (!appointmentId) {
    return { ok: false, failure: { kind: "no_linked_appointment" } };
  }

  const { data: apptRow, error: apptError } = await supabase
    .from("appointments")
    // BARE-TABLE embed WITHOUT selecting the service's studio_id. Migration
    // 0151 replaced the single-column appointments.service_id FK with a
    // composite (service_id, studio_id) FK; asking for studio_id inside the
    // embed makes PostgREST fail to resolve the relationship and return a NULL
    // service, which this loader would then read as "no booked service" and
    // block every payment. Same class of trap 0094/0151 caused before.
    .select("id, duration_minutes, service:services(name, price_cents)")
    .eq("id", appointmentId)
    .eq("studio_id", args.studioId)
    .eq("client_id", sessionRow.client_id as string)
    .maybeSingle();
  if (apptError) {
    return { ok: false, failure: { kind: "read_failed", stage: "appointment" } };
  }
  if (!apptRow) {
    return { ok: false, failure: { kind: "appointment_lineage_mismatch" } };
  }

  const embed = (apptRow as { service?: unknown }).service;
  const svc = (Array.isArray(embed) ? embed[0] : embed) as
    | { name?: string | null; price_cents?: number | null }
    | null;

  const serviceInput =
    svc && svc.name ? { name: svc.name, price_cents: svc.price_cents ?? null } : null;

  // Security: service-role read; studio and client come from the RLS-scoped rows above, never from arguments.
  const { data: pricingRows, error: pricingError } = await createAdminClient()
    .from("client_pricing")
    .select("service_name, price_cents, notes, effective_from")
    .eq("studio_id", args.studioId)
    .eq("client_id", sessionRow.client_id as string);
  // Constraint: never price with an incomplete set; a failed read is not zero rows.
  if (pricingError) {
    return {
      ok: false,
      failure: { kind: "read_failed", stage: "client_pricing" },
    };
  }

  const result = resolveAuthoritativeSessionPaymentAmount({
    service: serviceInput,
    appointmentDurationMinutes:
      (apptRow as { duration_minutes?: number | null }).duration_minutes ?? null,
    customPricing: (pricingRows ?? []) as Array<{
      service_name: string;
      price_cents: number;
      notes: string | null;
      effective_from: string;
    }>,
    today: todayInTz(args.studioTimezone),
  });

  return { ok: true, result, appointmentId };
}

export function loadFailureMessage(f: AuthoritativeAmountLoadFailure): string {
  switch (f.kind) {
    case "owner_only":
      return "Only the studio owner can view payment amounts.";
    case "session_not_found":
      return "This session is not available for payment.";
    case "no_linked_appointment":
      return "This session is not linked to a booked appointment, so there is no service price to charge.";
    case "appointment_lineage_mismatch":
      return "This session's appointment could not be verified. Refresh and try again.";
    case "read_failed":
      return "The current payment amount could not be confirmed. Refresh and try again.";
  }
}
