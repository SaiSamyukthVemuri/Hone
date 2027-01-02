"use server";

import { readActiveCardForStudioClient } from "@/lib/payment-methods/queries";
import { savedCardLabel } from "@/lib/payment-methods/card-label";
import { resolveAppointmentQuotedAmountCents } from "@/lib/billing/appointment-settlement";
import { splitPaymentsEnabled } from "@/lib/billing/visit-payments";
import { getStudioPaymentJurisdiction } from "@/lib/billing/payment-jurisdiction-server";
import { getAppointmentPaymentStates, type AppointmentPaymentState } from "@/lib/billing/appointment-payment-state";
import { loadCardOnFileForStudio, resolveCardOnFileStatus, type CardOnFileStatus } from "@/lib/payment-methods/card-on-file";
import { createClient } from "@/lib/supabase/server";
import { revalidatePath } from "next/cache";
import { ensureCheckoutChart, type CheckoutChartResult } from "@/lib/billing/checkout-chart";
import { checkoutChartOpenable } from "@/lib/billing/checkout-chart-rule";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { getAppointmentSaleTax } from "@/lib/billing/tax/sale-tax-rate-server";
import { CARD_GUARD_UNAVAILABLE_ERROR, CARD_MONEY_ELSEWHERE_ERROR, checkAppointmentCardMoney } from "@/lib/billing/appointment-card-guard";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { getSplitStateAction, type SplitState } from "@/app/(app)/visit-payment-actions";
import {
  resolveQuickCheckoutContext,
  type QuickCheckoutContext,
} from "@/lib/billing/quick-checkout";

export type QuickCheckoutContextResult = QuickCheckoutContext & {
  isOwner: boolean;
  cardChartOpenable?: boolean;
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
  if (!ctx.ok && ctx.noChart) {
    const live = await getDashboardCheckoutStateAction(appointmentId);
    const cardChartOpenable = !!live && live.chartOpenable && live.cardOnFile === "card_on_file"
      && (live.paymentState === "no_session" || live.paymentState === "chargeable" || live.paymentState === "settled_owing");
    return { ...ctx, isOwner: true, cardChartOpenable };
  }
  return { ...ctx, isOwner: practitioner.role === "owner" };
}

export type QuickCheckoutLoad = {
  context: QuickCheckoutContextResult;
  split: { enabled: boolean; state: SplitState | null };
};

// Constraint: each part keeps its own access checks; older browser builds still call the two parts.
export async function loadQuickCheckoutAction(appointmentId: string): Promise<QuickCheckoutLoad> {
  const split = getSplitStateAction(appointmentId).catch(() => ({ enabled: false, state: null }));
  const context = await getQuickCheckoutContextAction(appointmentId);
  return { context, split: await split };
}

export async function openCheckoutChartAction(appointmentId: string): Promise<CheckoutChartResult> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") return { ok: false, reason: "Only the studio owner can take payment." };
  if (typeof appointmentId !== "string" || !appointmentId) return { ok: false, reason: "Appointment not found in this studio." };
  const { data: appt, error } = await (await createClient())
    .from("appointments").select("client_id").eq("studio_id", studio.id).eq("id", appointmentId).maybeSingle();
  if (error) return { ok: false, reason: "Card status could not be verified." };
  const clientId = (appt as { client_id?: string | null } | null)?.client_id ?? null;
  // Constraint: a chart is opened from checkout only for a client whose saved card is on file.
  const card = clientId ? resolveCardOnFileStatus(await loadCardOnFileForStudio(studio.id, [clientId]), clientId) : null;
  if (card !== "card_on_file") return { ok: false, reason: card === "no_card" ? "This client has no saved card." : "Card status could not be verified." };
  const viewerIsOwner = practitioner.role === "owner";
  const state = (await getAppointmentPaymentStates(studio.id, [appointmentId], studio.timezone, viewerIsOwner)).get(appointmentId);
  // Constraint: only a priced visit that still owes payment gets a chart from checkout.
  if (state !== "no_session" && state !== "chargeable" && state !== "settled_owing") {
    return { ok: false, reason: "This visit has no card payment left to take." };
  }
  const cardGuard = await checkAppointmentCardMoney({
    studioId: studio.id, appointmentId, sessionId: "", livemode: inferStripeLivemode(), countPrepared: true,
  });
  if (cardGuard !== "clear") return { ok: false, reason: cardGuard === "unavailable" ? CARD_GUARD_UNAVAILABLE_ERROR : CARD_MONEY_ELSEWHERE_ERROR };
  const result = await ensureCheckoutChart({ studioId: studio.id, practitionerId: practitioner.id, appointmentId });
  if (result.ok && result.created) {
    revalidatePath("/dashboard");
    revalidatePath(`/calendar/${appointmentId}`);
  }
  return result;
}

export async function getDashboardCheckoutQuoteAction(appointmentId: string) {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") return null;
  const viewerIsOwner = practitioner.role === "owner";
  const [referenceCents, jurisdiction, splitEnabled] = await Promise.all([
    resolveAppointmentQuotedAmountCents(studio.id, appointmentId, studio.timezone, viewerIsOwner),
    getStudioPaymentJurisdiction(studio.id),
    splitPaymentsEnabled(studio.id),
  ]);
  return referenceCents === null ? null : {
    referenceCents,
    currency: jurisdiction.ok ? jurisdiction.jurisdiction.currency : null,
    splitEnabled,
    saleTax: await getAppointmentSaleTax(studio.id, appointmentId),
  };
}

export type DashboardCheckoutState = {
  paymentState: AppointmentPaymentState;
  cardOnFile: CardOnFileStatus | null;
  chartOpenable: boolean;
  savedCard?: string | null;
};

export async function getDashboardCheckoutStateAction(appointmentId: string): Promise<DashboardCheckoutState | null> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") return null;
  const viewerIsOwner = practitioner.role === "owner";
  if (typeof appointmentId !== "string" || !appointmentId) return null;
  const supabase = await createClient();
  const { data: appt, error } = await supabase
    .from("appointments")
    .select("id, client_id, practitioner_id, service:services(modality)")
    .eq("studio_id", studio.id)
    .eq("id", appointmentId)
    .maybeSingle();
  if (error || !appt) return null;
  const row = appt as {
    client_id: string | null;
    practitioner_id?: string | null;
    service?: { modality?: string | null } | Array<{ modality?: string | null }> | null;
  };
  const clientId = row.client_id;
  const svc = Array.isArray(row.service) ? row.service[0] : row.service;
  const [states, cardLoad] = await Promise.all([
    getAppointmentPaymentStates(studio.id, [appointmentId], studio.timezone, viewerIsOwner),
    clientId ? loadCardOnFileForStudio(studio.id, [clientId]) : Promise.resolve(null),
  ]);
  const cardOnFile = clientId ? resolveCardOnFileStatus(cardLoad, clientId) : null;
  const card = clientId && cardOnFile === "card_on_file" ? await readActiveCardForStudioClient(studio.id, clientId) : null;
  return {
    paymentState: states.get(appointmentId) ?? "unavailable",
    cardOnFile,
    savedCard: savedCardLabel(card),
    chartOpenable: checkoutChartOpenable({ clientId, practitionerId: row.practitioner_id, modality: svc?.modality }, practitioner.id),
  };
}
