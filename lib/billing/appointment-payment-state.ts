import "server-only";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { resolveAuthoritativeSessionPaymentAmount } from "@/lib/billing/session-payment-amount";
import { todayInTz } from "@/lib/booking/tz";
import { getAppointmentSettlements } from "@/lib/billing/appointment-settlement";
import type { SettlementMethod } from "@/lib/billing/settlement-types";
import { settlementCoverage } from "@/lib/billing/settlement-coverage";
import { readBilledVisits, billedPaymentState } from "@/lib/billing/billed-visits";
import type { PartPaid, SettledPayment } from "@/lib/billing/part-paid";
import { readSettledPayments } from "@/lib/billing/settled-fee-tax";
import { billedOutstanding, billedPartPaid, billedUnconfirmedCents, billedRefundAnswer, billedRefundReviewedLabel, type BilledVisitRows } from "@/lib/billing/visit-payments-core";
import { refundDisplayState } from "@/lib/billing/refund-display-state";

export type AppointmentPaymentState =
  | "paid"
  | "processing"
  | "refunded"
  | "refund_pending"
  | "refund_action"
  | "refund_needs_review"
  | "free"
  | "chargeable"
  | "no_session"
  | "unavailable"
  | "refund_review"
  | "settled_cash"
  | "settled_e_transfer"
  | "settled_other"
  | "settled_cash_part"
  | "settled_e_transfer_part"
  | "settled_other_part"
  | "settled_waived"
  | "settled_owing"
  | "settled_collected_none"
  | "payment_not_confirmed"
  | "refunded_full";

const PART_STATE_BY_METHOD: Partial<Record<SettlementMethod, AppointmentPaymentState>> = {
  paid_cash: "settled_cash_part",
  paid_e_transfer: "settled_e_transfer_part",
  paid_other_external: "settled_other_part",
};

export function settlementDisplayState(s: {
  method: SettlementMethod;
  amountCents: number;
  quotedAmountCents: number | null;
  subtotalCents?: number | null;
}): AppointmentPaymentState {
  const cover = settlementCoverage(s.method, s.amountCents, s.quotedAmountCents, s.subtotalCents);
  if (cover.kind === "part" && s.amountCents <= 0) return "settled_collected_none";
  if (cover.kind === "part") return PART_STATE_BY_METHOD[s.method] ?? SETTLEMENT_STATE_BY_METHOD[s.method];
  return SETTLEMENT_STATE_BY_METHOD[s.method];
}

export const SETTLEMENT_STATE_BY_METHOD: Record<
  SettlementMethod,
  AppointmentPaymentState
> = {
  paid_cash: "settled_cash",
  paid_e_transfer: "settled_e_transfer",
  paid_other_external: "settled_other",
  waived: "settled_waived",
  still_owes: "settled_owing",
};

type AttemptRow = {
  currency?: string | null;
  status: string | null;
  refund_status: string | null;
  amount_cents?: number | null;
  refund_amount_cents?: number | null;
  stripe_refund_status?: string | null;
  stripe_refund_id?: string | null;
  cumulative_full_refund_verified?: boolean;
};

export type AppointmentRefundState =
  | "paid"
  | "refund_pending"
  | "refund_action"
  | "refund_needs_review"
  | "refunded"
  | "refunded_full";

export function appointmentRefundState(a: AttemptRow): AppointmentRefundState {
  const refund = refundDisplayState({
    chargeStatus: a.status,
    amountCents: a.amount_cents ?? null,
    refundStatus: a.refund_status,
    refundAmountCents: a.refund_amount_cents ?? null,
    providerRefundStatus: a.stripe_refund_status ?? null,
    stripeRefundId: a.stripe_refund_id ?? null,
    cumulativeFullRefundVerified: a.cumulative_full_refund_verified === true,
  });
  switch (refund.kind) {
    case "not_refunded":
    case "failed":
      return "paid";
    case "refunded":
      return refund.remainingRefundableCents === 0 ? "refunded_full" : "refunded";
    case "pending":
      return "refund_pending";
    case "needs_action":
      return "refund_action";
    // Constraint: Sam 7 Dec; a refund Stripe reports failed or canceled needs review, never pending.
    case "needs_review":
    case "unclear":
      return "refund_needs_review";
  }
}

export function billedVisitPaymentState(
  bill: BilledVisitRows,
  cards: ReadonlyArray<{ status: string | null; amount_cents?: number | null; currency?: string | null }>,
): AppointmentPaymentState {
  if (bill.reviewOpen) return "refund_review";
  return billedRefundAnswer(bill.refunds) ?? billedPaymentState(bill, cards);
}

export function billedRefundReviewedNote(bill: BilledVisitRows): string | null {
  return billedRefundReviewedLabel(bill.refunds);
}

export function deriveAppointmentPaymentState(
  hasSession: boolean,
  attempts: ReadonlyArray<AttemptRow>,
  isFree = false,
): AppointmentPaymentState {
  if (!hasSession) return isFree ? "free" : "no_session";
  let processing = false;
  let refundedInFull = false;
  for (const a of attempts) {
    if (a.status === "succeeded") {
      const state = appointmentRefundState(a);
      // Constraint: another chart of the visit can be charged after a full refund, and that payment counts.
      if (state !== "refunded_full") return state;
      refundedInFull = true;
    }
    if (a.status === "pending_stripe") processing = true;
  }
  if (processing) return "processing";
  if (refundedInFull) return "refunded_full";
  if (isFree) return "free";
  return "chargeable";
}

export type FreeAppointmentIdsLoad =
  | { ok: true; freeAppointmentIds: Set<string> }
  | { ok: false };

async function getFreeAppointmentIds(
  studioId: string,
  appointmentIds: ReadonlyArray<string>,
  studioTimezone: string,
): Promise<FreeAppointmentIdsLoad> {
  const free = new Set<string>();
  if (appointmentIds.length === 0) return { ok: true, freeAppointmentIds: free };
  const supabase = await createClient();

  // Constraint: a failed read is never treated as no rows; that would invert a price.
  const { data: apptRows, error: apptError } = await supabase
    .from("appointments")
    .select("id, client_id, service_id, duration_minutes")
    .eq("studio_id", studioId)
    .in("id", [...appointmentIds]);
  if (apptError) return { ok: false };
  const appts = (apptRows ?? []) as Array<{
    id: string;
    client_id: string | null;
    service_id: string | null;
    duration_minutes: number | null;
  }>;
  if (appts.length === 0) return { ok: true, freeAppointmentIds: free };

  const serviceIds = [...new Set(appts.map((a) => a.service_id).filter(Boolean))] as string[];
  const clientIds = [...new Set(appts.map((a) => a.client_id).filter(Boolean))] as string[];

  const { data: serviceRows, error: serviceError } = serviceIds.length
    ? await supabase
        .from("services")
        .select("id, name, price_cents")
        .eq("studio_id", studioId)
        .in("id", serviceIds)
    : { data: [] as never[], error: null };
  if (serviceError) return { ok: false };
  const serviceById = new Map<string, { name: string; price_cents: number | null }>();
  for (const r of (serviceRows ?? []) as Array<{
    id: string;
    name: string;
    price_cents: number | null;
  }>) {
    serviceById.set(r.id, { name: r.name, price_cents: r.price_cents });
  }

  // Security: service-role read; studio and client come from the RLS-scoped rows above, never from arguments.
  const { data: pricingRows, error: pricingError } = clientIds.length
    ? await createAdminClient()
        .from("client_pricing")
        .select("client_id, service_name, price_cents, notes, effective_from")
        .eq("studio_id", studioId)
        .in("client_id", clientIds)
    : { data: [] as never[], error: null };
  if (pricingError) return { ok: false };
  const pricingByClient = new Map<
    string,
    Array<{ service_name: string; price_cents: number; notes: string | null; effective_from: string }>
  >();
  for (const r of (pricingRows ?? []) as Array<{
    client_id: string;
    service_name: string;
    price_cents: number;
    notes: string | null;
    effective_from: string;
  }>) {
    const bucket = pricingByClient.get(r.client_id) ?? [];
    bucket.push({
      service_name: r.service_name,
      price_cents: r.price_cents,
      notes: r.notes,
      effective_from: r.effective_from,
    });
    pricingByClient.set(r.client_id, bucket);
  }

  const today = todayInTz(studioTimezone);
  for (const a of appts) {
    const svc = a.service_id ? serviceById.get(a.service_id) : null;
    const result = resolveAuthoritativeSessionPaymentAmount({
      service: svc ? { name: svc.name, price_cents: svc.price_cents } : null,
      appointmentDurationMinutes: a.duration_minutes ?? null,
      customPricing: a.client_id ? (pricingByClient.get(a.client_id) ?? []) : [],
      today,
    });
    if (result.kind === "free") free.add(a.id);
  }
  return { ok: true, freeAppointmentIds: free };
}

const BILLED_IDS = new WeakMap<object, Set<string>>();
export function isBilledVisit(states: ReadonlyMap<string, AppointmentPaymentState>, appointmentId: string): boolean {
  return BILLED_IDS.get(states)?.has(appointmentId) ?? false;
}
const REVIEWED_NOTES = new WeakMap<object, Map<string, string>>();
export function refundReviewedNote(states: ReadonlyMap<string, AppointmentPaymentState>, appointmentId: string): string | null {
  return REVIEWED_NOTES.get(states)?.get(appointmentId) ?? null;
}

const PART_PAID = new WeakMap<object, Map<string, PartPaid>>();
export function appointmentPartPaid(states: ReadonlyMap<string, AppointmentPaymentState>, appointmentId: string): PartPaid | null {
  return PART_PAID.get(states)?.get(appointmentId) ?? null;
}

const UNCONFIRMED = new WeakMap<object, Map<string, number>>();
export function appointmentUnconfirmedCents(states: ReadonlyMap<string, AppointmentPaymentState>, appointmentId: string): number {
  return UNCONFIRMED.get(states)?.get(appointmentId) ?? 0;
}

export async function getAppointmentPaymentStates(
  studioId: string,
  appointmentIds: ReadonlyArray<string>,
  studioTimezone: string,
  viewerIsOwner: boolean,
): Promise<Map<string, AppointmentPaymentState>> {
  const out = new Map<string, AppointmentPaymentState>();
  const billedIds = new Set<string>();
  BILLED_IDS.set(out, billedIds);
  const reviewedNotes = new Map<string, string>();
  REVIEWED_NOTES.set(out, reviewedNotes);
  const partPaidVisits = new Map<string, PartPaid>();
  PART_PAID.set(out, partPaidVisits);
  const unconfirmedVisits = new Map<string, number>();
  UNCONFIRMED.set(out, unconfirmedVisits);
  const ids = [...new Set(appointmentIds)].filter(Boolean);
  if (ids.length === 0) return out;

  if (!viewerIsOwner) {
    for (const apptId of ids) out.set(apptId, "unavailable");
    return out;
  }

  const supabase = await createClient();

  const settlementLoadPromise = getAppointmentSettlements(studioId, ids, viewerIsOwner);
  const freeLoadPromise = getFreeAppointmentIds(studioId, ids, studioTimezone);
  const billedLoadPromise = readBilledVisits(supabase, studioId, ids);
  for (const pending of [settlementLoadPromise, freeLoadPromise, billedLoadPromise]) {
    pending.catch(() => undefined);
  }

  // Constraint: deleted charts are read too, so card money on a deleted chart still counts for its visit.
  const { data: sessionRows, error: sessionError } = await supabase
    .from("sessions")
    .select("id, appointment_id, deleted_at")
    .eq("studio_id", studioId)
    .in("appointment_id", ids);

  const sessionToAppt = new Map<string, string>();
  const deletedCharts = new Set<string>();
  const apptHasSession = new Set<string>();
  for (const s of (sessionRows ?? []) as Array<{
    id: string;
    appointment_id: string | null;
    deleted_at?: string | null;
  }>) {
    if (!s.appointment_id) continue;
    sessionToAppt.set(s.id, s.appointment_id);
    if (s.deleted_at != null) deletedCharts.add(s.id);
    else apptHasSession.add(s.appointment_id);
  }

  let attemptsUntrusted = false;
  const attemptsByAppt = new Map<string, AttemptRow[]>();
  const sessionIds = [...sessionToAppt.keys()];
  if (sessionIds.length > 0) {
    const { data: attemptRows, error: attemptError } = await supabase
      .from("payment_charge_attempts")
      .select(
        "session_id, status, refund_status, amount_cents, refund_amount_cents, stripe_refund_status, stripe_refund_id, stripe_charge_refund_event_id",
      )
      .eq("studio_id", studioId)
      .eq("charge_reason", "session_payment")
      .eq("stripe_livemode", inferStripeLivemode())
      .in("session_id", sessionIds)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true });
    if (attemptError) attemptsUntrusted = true;
    for (const a of (attemptRows ?? []) as Array<{
      session_id: string;
      status: string | null;
      refund_status: string | null;
      amount_cents: number | null;
      refund_amount_cents: number | null;
      stripe_refund_status: string | null;
      stripe_refund_id: string | null;
      stripe_charge_refund_event_id: string | null;
    }>) {
      const apptId = sessionToAppt.get(a.session_id);
      if (!apptId) continue;
      if (deletedCharts.has(a.session_id)) {
        if (a.status !== "succeeded" && a.status !== "pending_stripe") continue;
        if (a.refund_status === "succeeded" && (a.refund_amount_cents ?? 0) >= (a.amount_cents ?? 0)) continue;
        apptHasSession.add(apptId);
      }
      const bucket = attemptsByAppt.get(apptId) ?? [];
      bucket.push({
        status: a.status,
        refund_status: a.refund_status,
        amount_cents: a.amount_cents,
        refund_amount_cents: a.refund_amount_cents,
        stripe_refund_status: a.stripe_refund_status,
        stripe_refund_id: a.stripe_refund_id,
        cumulative_full_refund_verified:
          typeof a.stripe_charge_refund_event_id === "string" && a.stripe_charge_refund_event_id.length > 0,
      });
      attemptsByAppt.set(apptId, bucket);
    }
  }

  const transactionStateTrusted = !sessionError && !attemptsUntrusted;

  if (!transactionStateTrusted) {
    for (const apptId of ids) out.set(apptId, "unavailable");
    return out;
  }

  const settlementLoad = await settlementLoadPromise;

  const freeLoad = await freeLoadPromise;

  const billedLoad = await billedLoadPromise;

  const settledPayments = settlementLoad.ok ? await readSettledPayments(studioId, [...settlementLoad.byAppointmentId.values()]) : new Map<string, SettledPayment>();
  const setSettlementState = (apptId: string, state: AppointmentPaymentState) => {
    const payment = settledPayments.get(apptId);
    if (payment?.kind === "part") partPaidVisits.set(apptId, payment.partPaid);
    out.set(apptId, payment?.kind === "not_confirmed" ? "payment_not_confirmed" : state);
  };

  for (const apptId of ids) {
    const bill = billedLoad.ok ? billedLoad.billed.get(apptId) : undefined;
    if (!billedLoad.ok) {
      out.set(apptId, "unavailable");
      continue;
    }
    if (bill) {
      billedIds.add(apptId);
      const note = billedRefundReviewedNote(bill);
      if (note) reviewedNotes.set(apptId, note);
      const cards = bill.cards ? bill.cards.map((c) => ({ status: c.status, amount_cents: c.amountCents, currency: c.currency })) : (attemptsByAppt.get(apptId) ?? []);
      const state = billedVisitPaymentState(bill, cards);
      out.set(apptId, state);
      const owed = state === "chargeable" ? billedOutstanding(bill, cards.map((c) => ({ status: c.status, amountCents: c.amount_cents ?? null, currency: c.currency ?? null }))) : null;
      const part = owed?.kind === "owed" ? billedPartPaid(bill, owed.outstandingCents) : null;
      if (part) partPaidVisits.set(apptId, part);
      else if (owed?.kind === "owed") unconfirmedVisits.set(apptId, billedUnconfirmedCents(bill));
      continue;
    }
    const hasSession = apptHasSession.has(apptId);
    const attempts = attemptsByAppt.get(apptId) ?? [];
    const transactionOnly = deriveAppointmentPaymentState(
      hasSession,
      attempts,
      false,
    );
    if (
      transactionOnly === "paid" ||
      transactionOnly === "refunded" ||
      transactionOnly === "refund_pending" ||
      transactionOnly === "refund_action" ||
      transactionOnly === "refund_needs_review" ||
      transactionOnly === "processing"
    ) {
      out.set(apptId, transactionOnly);
      continue;
    }
    if (transactionOnly === "refunded_full") {
      const settlement = settlementLoad.ok
        ? settlementLoad.byAppointmentId.get(apptId)
        : undefined;
      if (settlement && settlement.method !== "still_owes") setSettlementState(apptId, settlementDisplayState(settlement));
      else out.set(apptId, "refunded_full");
      continue;
    }
    if (!settlementLoad.ok) {
      out.set(apptId, "unavailable");
      continue;
    }
    const settlement = settlementLoad.byAppointmentId.get(apptId);
    if (settlement) {
      setSettlementState(apptId, settlementDisplayState(settlement));
      continue;
    }
    if (!freeLoad.ok) {
      out.set(apptId, "unavailable");
      continue;
    }
    out.set(
      apptId,
      deriveAppointmentPaymentState(
        hasSession,
        attempts,
        freeLoad.freeAppointmentIds.has(apptId),
      ),
    );
  }

  return out;
}
