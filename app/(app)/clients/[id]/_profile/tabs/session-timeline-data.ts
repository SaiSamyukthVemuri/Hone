import "server-only";

import { balanceBillsFollow } from "@/lib/billing/opening-payment";
import { canViewClientBilling } from "@/lib/clients/profile-tabs";
import { refundDisplayState } from "@/lib/billing/refund-display-state";
import type { RecordedPaymentReference } from "@/lib/billing/recorded-payment-receipt";
import { EXTERNALLY_COLLECTED_METHODS, SETTLEMENT_ACTION_LABEL, SETTLEMENT_BADGE_LABEL } from "@/lib/billing/settlement-types";
import { readInChunks } from "@/lib/dashboard/in-chunks";
import { compareChartedRecency } from "@/lib/sessions/charted-session";
import { inferStripeLivemode } from "@/lib/stripe/server";
import type { ClientAppointmentTimelineRow, SessionWithEntries } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";

const PAGE_SIZE = 15;

export type TimelineRow = {
  id: string;
  started_at: string;
  appointment: ClientAppointmentTimelineRow | null;
  session: SessionWithEntries | null;
  showVisitPayments: boolean;
};

export type TimelinePage = {
  rows: TimelineRow[];
  otherAppointments: ClientAppointmentTimelineRow[];
  page: number;
  pages: number;
};

export function planSessionTimeline(
  sessions: readonly SessionWithEntries[],
  appointments: readonly ClientAppointmentTimelineRow[],
  now: number,
  requestedPage: unknown,
): TimelinePage {
  const appointmentById = new Map(appointments.map((row) => [row.id, row]));
  const represented = new Set(sessions.flatMap((session) => session.appointment_id ?? []));
  const rows: TimelineRow[] = sessions.map((session) => ({
    id: session.id,
    started_at: session.started_at,
    appointment: appointmentById.get(session.appointment_id ?? "") ?? null,
    session,
    showVisitPayments: false,
  }));
  const otherAppointments: ClientAppointmentTimelineRow[] = [];
  for (const appointment of appointments) {
    const alreadyLinked = represented.has(appointment.id);
    if (appointment.status === "cancelled" || appointment.status === "no_show" || Date.parse(appointment.starts_at) > now
      || (appointment.linked_session && !alreadyLinked)) {
      otherAppointments.push(appointment);
    } else if (!alreadyLinked) {
      rows.push({ id: appointment.id, started_at: appointment.starts_at, appointment, session: null, showVisitPayments: false });
    }
  }
  rows.sort(compareChartedRecency);
  const claimed = new Set<string>();
  for (const row of rows) {
    const id = row.session?.appointment_id ?? row.appointment?.id;
    if (!id || row.session?.record_status === "void" || claimed.has(id)) continue;
    claimed.add(id);
    row.showVisitPayments = true;
  }
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const requested = typeof requestedPage === "string" && /^[1-9]\d{0,6}$/.test(requestedPage)
    ? Number(requestedPage) : 1;
  const page = Math.min(requested, pages);
  return { rows: rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE), otherAppointments, page, pages };
}

export type TimelineReceipt = { source: "charge_attempt"; id: string } | RecordedPaymentReference;

export type TimelinePayment = {
  id: string;
  label: string;
  amount: { cents: number; currency: string } | null;
  receipt: TimelineReceipt | null;
  outstanding?: true;
};

export type TimelineAttachments = {
  photos: Map<string, number> | null;
  payments: { cards: Map<string, TimelinePayment[]> | null; visits: Map<string, TimelinePayment[]> | null } | null;
};

type TimelineScope = { studioId: string; clientId: string };
type SignedInClient = Awaited<ReturnType<typeof createClient>>;
type CardRow = {
  id: string;
  session_id: string;
  status: string;
  amount_cents: number;
  currency: string;
  stripe_payment_intent_id: string | null;
  charged_at: string | null;
  refund_status: string | null;
  refund_amount_cents: number | null;
  stripe_refund_status: string | null;
  stripe_refund_id: string | null;
  stripe_charge_refund_event_id: string | null;
};
type VisitPaymentRow = {
  id: string;
  appointment_id: string;
  method: string;
  amount_cents: number;
  currency: string;
  state?: string;
  superseded_at?: string | null;
};

function money(row: { amount_cents: number; currency: string }) {
  if (!Number.isSafeInteger(row.amount_cents) || row.amount_cents <= 0 || !/^[a-z]{3}$/i.test(row.currency)) return null;
  return { cents: row.amount_cents, currency: row.currency };
}

function addPayment(map: Map<string, TimelinePayment[]>, id: string, payment: TimelinePayment) {
  const rows = map.get(id);
  if (rows) rows.push(payment);
  else map.set(id, [payment]);
}

async function loadPhotos(
  supabase: SignedInClient,
  scope: TimelineScope,
  ids: readonly string[],
): Promise<Map<string, number> | null> {
  const result = await readInChunks<{ session_id: string }>(ids, (chunk) => supabase.from("treatment_images")
    .select("session_id").eq("studio_id", scope.studioId).eq("client_id", scope.clientId)
    .is("deleted_at", null).in("session_id", chunk));
  if (!result.ok) return null;
  const counts = new Map<string, number>();
  for (const row of result.rows) counts.set(row.session_id, (counts.get(row.session_id) ?? 0) + 1);
  return counts;
}

async function loadCardPayments(supabase: SignedInClient, scope: TimelineScope, ids: readonly string[]) {
  const map = new Map<string, TimelinePayment[]>();
  if (ids.length === 0) return map;
  const result = await readInChunks<CardRow>(ids, (chunk) => supabase.from("payment_charge_attempts")
    .select("id, session_id, status, amount_cents, currency, stripe_payment_intent_id, charged_at, refund_status, refund_amount_cents, stripe_refund_status, stripe_refund_id, stripe_charge_refund_event_id")
    .eq("studio_id", scope.studioId).eq("client_id", scope.clientId).eq("charge_reason", "session_payment")
    .eq("stripe_livemode", inferStripeLivemode()).eq("status", "succeeded").in("session_id", chunk)
    .order("charged_at", { ascending: false }).order("id"));
  if (!result.ok) return null;
  const allowed = new Set(ids);
  for (const row of result.rows) {
    const amount = money(row);
    if (!allowed.has(row.session_id) || row.status !== "succeeded" || !amount
      || !row.stripe_payment_intent_id?.trim() || !row.charged_at || !Number.isFinite(Date.parse(row.charged_at))) continue;
    const refund = refundDisplayState({
      chargeStatus: row.status,
      amountCents: amount.cents,
      refundStatus: row.refund_status,
      refundAmountCents: row.refund_amount_cents,
      providerRefundStatus: row.stripe_refund_status,
      stripeRefundId: row.stripe_refund_id,
      cumulativeFullRefundVerified: Boolean(row.stripe_charge_refund_event_id),
    });
    let label = "Original card payment";
    if (refund.kind === "refunded") label = refund.remainingRefundableCents === 0 ? "Card payment refunded" : "Card payment partially refunded";
    else if (refund.kind === "pending" || refund.kind === "needs_action") label = "Card refund pending";
    else if (refund.kind === "unclear" || refund.kind === "needs_review") label = "Card refund under review";
    addPayment(map, row.session_id, { id: row.id, label, amount, receipt: { source: "charge_attempt", id: row.id } });
  }
  return map;
}

async function loadVisitPayments(supabase: SignedInClient, studioId: string, ids: readonly string[]) {
  const read = (table: "appointment_settlements" | "visit_external_payments") =>
    readInChunks<VisitPaymentRow>(ids, (chunk) => {
      const evidence = table === "appointment_settlements" ? "superseded_at" : "state";
      const query = supabase.from(table).select<string, VisitPaymentRow>(`id, appointment_id, method, amount_cents, currency, ${evidence}`)
        .eq("studio_id", studioId).in("appointment_id", chunk);
      return table === "appointment_settlements" ? query.is("superseded_at", null) : query.eq("state", "confirmed");
    });
  // Security: these appointment IDs come from the already studio- and client-scoped timeline.
  const [legacy, split] = await Promise.all([read("appointment_settlements"), read("visit_external_payments")]);
  if (!legacy.ok || !split.ok) return null;
  const currentSettlements = legacy.rows.filter((row) => row.superseded_at === null);
  const confirmedSplitPayments = split.rows.filter((row) => row.state === "confirmed");
  const splitVisits = new Set(confirmedSplitPayments.map((row) => row.appointment_id));
  const both = currentSettlements.filter((row) => splitVisits.has(row.appointment_id));
  if (!(await balanceBillsFollow(supabase, studioId, new Map(both.map((row) => [row.appointment_id, row.id]))))) return null;
  const map = new Map<string, TimelinePayment[]>();
  const allowed = new Set(ids);
  const sourced = [
    ...currentSettlements.map((row) => ({ row, source: "settlement" as const })),
    ...confirmedSplitPayments.map((row) => ({ row, source: "visit_external_payment" as const })),
  ];
  for (const { row, source } of sourced) {
    if (!allowed.has(row.appointment_id)) continue;
    const method = EXTERNALLY_COLLECTED_METHODS.find((value) => value === row.method);
    const receipt = { source, id: row.id };
    if (method) {
      const amount = money(row);
      if (amount) addPayment(map, row.appointment_id, { id: row.id, label: `Studio-recorded ${SETTLEMENT_ACTION_LABEL[method].toLowerCase()}`, amount, receipt });
    } else if (row.method === "waived") {
      addPayment(map, row.appointment_id, { id: row.id, label: SETTLEMENT_BADGE_LABEL.waived, amount: money(row), receipt });
    } else if (row.method === "still_owes") {
      addPayment(map, row.appointment_id, { id: row.id, label: SETTLEMENT_BADGE_LABEL.still_owes, amount: money(row), receipt: null, outstanding: true });
    }
  }
  return map;
}

export async function loadTimelineAttachments(scope: TimelineScope & {
  viewerRole: string | null;
  rows: readonly TimelineRow[];
}): Promise<TimelineAttachments> {
  const owner = canViewClientBilling(scope.viewerRole);
  const chartIds = scope.rows.flatMap((row) => row.session?.id ?? []);
  const appointmentIds = scope.rows.flatMap((row) => {
    if (!row.showVisitPayments) return [];
    return row.session?.appointment_id ?? row.appointment?.id ?? [];
  });
  const unavailable = () => ({ photos: null, payments: owner ? { cards: null, visits: null } : null });
  try {
    const supabase = await createClient();
    const [photos, cards, visits] = await Promise.all([
      loadPhotos(supabase, scope, chartIds).catch(() => null),
      owner ? loadCardPayments(supabase, scope, chartIds).catch(() => null) : null,
      owner ? loadVisitPayments(supabase, scope.studioId, appointmentIds).catch(() => null) : null,
    ]);
    return { photos, payments: owner ? { cards, visits } : null };
  } catch {
    return unavailable();
  }
}
