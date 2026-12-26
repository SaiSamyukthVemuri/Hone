import "server-only";
import { clientDisplayName } from "@/lib/clients/identity";
import { createClient } from "@/lib/supabase/server";
import { getStudioPaymentJurisdiction } from "@/lib/billing/payment-jurisdiction-server";
import type { PaymentCurrency } from "@/lib/billing/payment-jurisdiction";
import { getSessionPaymentEligibility } from "@/lib/billing/session-payment-eligibility";
import { getAuthoritativeSessionPaymentAmount } from "@/lib/billing/authoritative-session-payment";
import type { SessionPaymentAmountResult } from "@/lib/billing/session-payment-amount";
import type { SessionPaymentEligibility } from "@/lib/billing/session-payment-types";
import {
  getAppointmentSettlements,
  resolveAppointmentQuotedAmountCents,
} from "@/lib/billing/appointment-settlement";
import { readSettledFeeTax, settledInOtherCurrency } from "@/lib/billing/settled-fee-tax";
import type { SettlementMethod } from "@/lib/billing/settlement-types";
import { getAppointmentSaleTax } from "@/lib/billing/tax/sale-tax-rate-server";
import type { RecordedTax } from "@/lib/billing/tax/recorded-sale-tax";
import type { AppointmentSaleTax } from "@/lib/billing/tax/sale-tax-rate";

export type AppointmentSettlementContext = {
  appointmentId: string;
  canRecord: boolean;
  settledMethod: SettlementMethod | null;
  settledId: string | null;
  settledAmountCents: number | null;
  settledQuotedCents: number | null;
  settledSubtotalCents?: number | null;
  settledFeeTax?: RecordedTax | null;
  settledOtherCurrency?: boolean;
  quotedAmountCents: number | null;
  currency?: PaymentCurrency | null;
  saleTax?: AppointmentSaleTax | null;
};

export type QuickCheckoutContext =
  | {
      ok: true;
      sessionId: string;
      clientId: string;
      clientName: string;
      appointment: {
        id: string;
        status: string | null;
        startsAt: string | null;
        serviceName: string | null;
      };
      eligibility: SessionPaymentEligibility;
      amountResult: SessionPaymentAmountResult | null;
      settlement: AppointmentSettlementContext;
    }
  | {
      ok: false;
      reason: string;
      clientId: string | null;
      retryable?: true;
      noChart?: true;
      settlement: AppointmentSettlementContext | null;
    };

type Args = {
  studioId: string;
  studioTimezone: string;
  appointmentId: string;
  viewerIsOwner: boolean;
};

function inStudioCurrency(settlement: AppointmentSettlementContext, settled: string | null, currency: PaymentCurrency | null): AppointmentSettlementContext {
  return { ...settlement, currency, ...(settledInOtherCurrency(settled, currency) ? { settledOtherCurrency: true } : {}) };
}

export async function resolveQuickCheckoutContext(
  args: Args,
): Promise<QuickCheckoutContext> {
  const supabase = await createClient();

  // Security: no client-supplied studio, amount or status is trusted; everything comes from the row.
  const { data: appt, error: appointmentError } = await supabase
    .from("appointments")
    .select(
      "id, studio_id, status, starts_at, duration_minutes, client_id, service_id, client:clients(name, preferred_name), service:services(name, price_cents)",
    )
    .eq("studio_id", args.studioId)
    .eq("id", args.appointmentId)
    .maybeSingle();

  if (appointmentError) {
    return { ok: false, reason: "Could not load this appointment.", clientId: null, settlement: null, retryable: true };
  }
  if (!appt) {
    return {
      ok: false,
      reason: "Appointment not found in this studio.",
      clientId: null,
      settlement: null,
    };
  }

  const clientId = (appt.client_id as string | null) ?? null;
  const clientEmbed = (appt as { client?: unknown }).client;
  const clientObj = (Array.isArray(clientEmbed) ? clientEmbed[0] : clientEmbed) as
    | { name?: string | null; preferred_name?: string | null }
    | null;
  const clientName = clientDisplayName({ name: clientObj?.name ?? "", preferred_name: clientObj?.preferred_name }) || "Client";
  const svcEmbed = (appt as { service?: unknown }).service;
  const svcObj = (Array.isArray(svcEmbed) ? svcEmbed[0] : svcEmbed) as
    | { name?: string | null; price_cents?: number | null }
    | null;

  const settlements = await getAppointmentSettlements(
    args.studioId,
    [args.appointmentId],
    args.viewerIsOwner,
  );
  if (!settlements.ok) {
    return {
      ok: false,
      reason:
        "We could not load this appointment's payment status.",
      clientId,
      settlement: null,
      retryable: true,
    };
  }
  const live = settlements.byAppointmentId.get(args.appointmentId) ?? null;
  const [settledFeeTax, quotedAmountCents, saleTax, { data: sessionRow, error: sessionError }] = await Promise.all([
    readSettledFeeTax(args.studioId, live),
    resolveAppointmentQuotedAmountCents(
      args.studioId,
      args.appointmentId,
      args.studioTimezone,
      args.viewerIsOwner,
    ),
    getAppointmentSaleTax(args.studioId, args.appointmentId),
    supabase
      .from("sessions")
      .select("id")
      .eq("studio_id", args.studioId)
      .eq("appointment_id", args.appointmentId)
      .is("deleted_at", null)
      .order("started_at", { ascending: false, nullsFirst: false })
      .limit(1)
      .maybeSingle(),
  ]);
  if (sessionError) {
    return { ok: false, reason: "Could not verify this appointment’s treatment chart.", clientId, settlement: null, retryable: true };
  }

  const apptStatus = (appt.status as string | null) ?? null;
  const settlement: AppointmentSettlementContext = {
    appointmentId: appt.id as string,
    canRecord: apptStatus === "completed",
    settledMethod: live?.method ?? null,
    settledId: live?.id ?? null,
    settledAmountCents: live?.amountCents ?? null,
    settledQuotedCents: live?.quotedAmountCents ?? null,
    settledSubtotalCents: live?.subtotalCents ?? null,
    settledFeeTax,
    quotedAmountCents,
    saleTax,
  };

  if (!sessionRow) {
    const jurisdiction = settlement.canRecord ? await getStudioPaymentJurisdiction(args.studioId) : null;
    return {
      ok: false,
      reason:
        "No treatment session for this appointment yet, so a card charge is not available.",
      clientId,
      noChart: true,
      settlement: inStudioCurrency(settlement, live?.currency ?? null, jurisdiction?.ok ? jurisdiction.jurisdiction.currency : null),
    };
  }
  const sessionId = sessionRow.id as string;

  const [jurisdiction, eligibility, priced] = await Promise.all([
    settlement.canRecord ? getStudioPaymentJurisdiction(args.studioId) : null,
    getSessionPaymentEligibility({
      studioId: args.studioId,
      sessionId,
    }),
    getAuthoritativeSessionPaymentAmount({
      studioId: args.studioId,
      sessionId,
      studioTimezone: args.studioTimezone,
      viewerIsOwner: args.viewerIsOwner,
    }),
  ]);
  const amountResult = priced.ok ? priced.result : null;

  return {
    ok: true,
    sessionId,
    clientId: clientId ?? (eligibility.client?.id ?? ""),
    clientName,
    appointment: {
      id: appt.id as string,
      status: (appt.status as string | null) ?? null,
      startsAt: (appt.starts_at as string | null) ?? null,
      serviceName: svcObj?.name ?? null,
    },
    eligibility,
    amountResult,
    settlement: inStudioCurrency(settlement, live?.currency ?? null, jurisdiction?.ok ? jurisdiction.jurisdiction.currency : null),
  };
}
