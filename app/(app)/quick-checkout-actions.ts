"use server";

import { resolveAppointmentQuotedAmountCents } from "@/lib/billing/appointment-settlement";
import { getStudioPaymentJurisdiction } from "@/lib/billing/payment-jurisdiction-server";
import { getAppointmentPaymentStates, type AppointmentPaymentState } from "@/lib/billing/appointment-payment-state";
import { loadCardOnFileForStudio, resolveCardOnFileStatus, type CardOnFileStatus } from "@/lib/payment-methods/card-on-file";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { getAppointmentSaleTax } from "@/lib/billing/tax/sale-tax-rate-server";
import {
  resolveQuickCheckoutContext,
  type QuickCheckoutContext,
} from "@/lib/billing/quick-checkout";

export type QuickCheckoutContextResult = QuickCheckoutContext & {
  isOwner: boolean;
};

export async function getQuickCheckoutContextAction(
  appointmentId: string,
): Promise<QuickCheckoutContextResult> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return {
      ok: false,
      reason: "Only the studio owner can take payment.",
      clientId: null,
      settlement: null,
      isOwner: false,
    };
  }
  const ctx = await resolveQuickCheckoutContext({
    studioId: studio.id,
    studioTimezone: studio.timezone,
    viewerIsOwner: practitioner.role === "owner",
    appointmentId: typeof appointmentId === "string" ? appointmentId : "",
  });
  return { ...ctx, isOwner: practitioner.role === "owner" };
}

export async function getDashboardCheckoutQuoteAction(appointmentId: string) {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") return null;
  const viewerIsOwner = practitioner.role === "owner";
  const [referenceCents, jurisdiction] = await Promise.all([
    resolveAppointmentQuotedAmountCents(studio.id, appointmentId, studio.timezone, viewerIsOwner),
    getStudioPaymentJurisdiction(studio.id),
  ]);
  return referenceCents === null ? null : {
    referenceCents,
    currency: jurisdiction.ok ? jurisdiction.jurisdiction.currency : null,
    saleTax: await getAppointmentSaleTax(studio.id, appointmentId),
  };
}

export type DashboardCheckoutState = {
  paymentState: AppointmentPaymentState;
  cardOnFile: CardOnFileStatus | null;
};

export async function getDashboardCheckoutStateAction(appointmentId: string): Promise<DashboardCheckoutState | null> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") return null;
  const viewerIsOwner = practitioner.role === "owner";
  if (typeof appointmentId !== "string" || !appointmentId) return null;
  const supabase = await createClient();
  const { data: appt, error } = await supabase
    .from("appointments")
    .select("id, client_id")
    .eq("studio_id", studio.id)
    .eq("id", appointmentId)
    .maybeSingle();
  if (error || !appt) return null;
  const clientId = (appt as { client_id: string | null }).client_id;
  const [states, cardLoad] = await Promise.all([
    getAppointmentPaymentStates(studio.id, [appointmentId], studio.timezone, viewerIsOwner),
    clientId ? loadCardOnFileForStudio(studio.id, [clientId]) : Promise.resolve(null),
  ]);
  return {
    paymentState: states.get(appointmentId) ?? "unavailable",
    cardOnFile: clientId ? resolveCardOnFileStatus(cardLoad, clientId) : null,
  };
}
