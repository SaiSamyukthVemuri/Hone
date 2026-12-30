import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { readInChunks, type ChunkRead } from "@/lib/dashboard/in-chunks";
import { aggregateRefundGaps } from "@/lib/billing/visit-payments-core";

import { readWithPlatformFee } from "@/lib/billing/platform-fee";
import type { MoneyVia, RefundOf, StatementCardRow, StatementLegacyFeeRow, StatementPlatformFee } from "./statement";
import type { AssembleAppointment, AssembleSettlementRow } from "./statement-document-assemble";

function readStatementChunks<Row>(ids: readonly string[], read: (chunk: string[]) => PromiseLike<ChunkRead<Row>>) {
  return readInChunks<Row>(ids, async (chunk) => {
    const { data, error } = await read(chunk);
    if (error || !Array.isArray(data)) return { data: null, error: true };
    return { data, error: null };
  });
}

const PAGE = 500;
export const MAX_PAGES = 20;
export const APPOINTMENT_READ_CAP = MAX_PAGES * PAGE;
const FEE_REASONS = ["no_show_fee", "late_cancellation_fee"];

type ApptDb = {
  id: string;
  client_id: string | null;
  starts_at: string;
  status: string;
  practitioner_id: string | null;
  service_id: string | null;
  duration_minutes: number | null;
};

export type AppointmentScope = { clientId?: string; startUtc?: string; endUtc?: string };

export async function readAppointmentsKeyset(
  supabase: SupabaseClient,
  studioId: string,
  scope: AppointmentScope,
): Promise<{ ok: true; rows: AssembleAppointment[] } | { ok: false; reason: "read_failed" | "too_many_appointments" }> {
  const rows: ApptDb[] = [];
  let cursor: { startsAt: string; id: string } | null = null;
  for (let page = 0; ; page++) {
    if (page >= MAX_PAGES) return { ok: false, reason: "too_many_appointments" };
    let q = supabase
      .from("appointments")
      .select("id, client_id, starts_at, status, practitioner_id, service_id, duration_minutes")
      .eq("studio_id", studioId);
    if (scope.clientId) q = q.eq("client_id", scope.clientId);
    if (scope.startUtc) q = q.gte("starts_at", scope.startUtc);
    if (scope.endUtc) q = q.lt("starts_at", scope.endUtc);
    q = q.order("starts_at", { ascending: true }).order("id", { ascending: true }).limit(PAGE);
    if (cursor) q = q.or(`starts_at.gt."${cursor.startsAt}",and(starts_at.eq."${cursor.startsAt}",id.gt."${cursor.id}")`);
    const { data, error } = await q;
    if (error || !Array.isArray(data)) return { ok: false, reason: "read_failed" };
    const got = data as unknown as ApptDb[];
    if (got.length > PAGE) return { ok: false, reason: "read_failed" };
    rows.push(...got);
    if (got.length < PAGE) break;
    const last = got[got.length - 1];
    cursor = { startsAt: last.starts_at, id: last.id };
  }
  const seen = new Set<string>();
  for (const a of rows) {
    if (seen.has(a.id) || !a.client_id) return { ok: false, reason: "read_failed" };
    if (scope.clientId && a.client_id !== scope.clientId) return { ok: false, reason: "read_failed" };
    seen.add(a.id);
  }
  return {
    ok: true,
    rows: rows.map((a) => ({
      id: a.id,
      clientId: a.client_id as string,
      startsAt: a.starts_at,
      status: a.status,
      practitionerId: a.practitioner_id,
      serviceId: a.service_id,
      durationMinutes: a.duration_minutes,
    })),
  };
}

type CardDb = {
  id: string;
  visit_bill_id?: string | null;
  charge_reason: string | null;
  status: string | null;
  amount_cents: number | null;
  currency: string | null;
  refund_status: string | null;
  refund_amount_cents: number | null;
  stripe_refund_status: string | null;
  stripe_refund_id: string | null;
  stripe_charge_refund_event_id: string | null;
  stripe_livemode: boolean | null;
  appointment_id: string | null;
  session_id: string | null;
  stripe_payment_intent_id: string | null;
  platform_fee_cents?: number | null;
  platform_fee_refunded_cents?: number | null;
  platform_fee_returns?: Array<{ amount: number; dispute?: string }> | null;
  platform_fee_checked_at?: string | null;
};
const statementPlatformFee = (r: CardDb & { platform_fee_cents: number }): StatementPlatformFee =>
  r.platform_fee_checked_at && typeof r.platform_fee_refunded_cents === "number"
    ? { cents: r.platform_fee_cents, returnedCents: r.platform_fee_refunded_cents, returnedForDisputesCents: (r.platform_fee_returns ?? []).reduce((n, f) => n + (f.dispute ? f.amount : 0), 0) }
    : { cents: r.platform_fee_cents, returnedCents: null, returnedForDisputesCents: null };
const CARD_COLS =
  "id, charge_reason, status, amount_cents, currency, refund_status, refund_amount_cents, stripe_refund_status, stripe_refund_id, stripe_charge_refund_event_id, stripe_livemode, appointment_id, session_id, visit_bill_id, stripe_payment_intent_id";
const EXTERNAL_VIA: Record<string, MoneyVia> = { paid_cash: "cash", paid_e_transfer: "e_transfer", paid_other_external: "other" };

export type MoneyRows = { cardRows: StatementCardRow[]; settlementRows: AssembleSettlementRow[]; legacyFeeRows: StatementLegacyFeeRow[] };

// Security: platformFees is only for the owner's own statement and exports, never a client's.
export async function readMoneyForAppointments(
  supabase: SupabaseClient,
  studioId: string,
  ids: readonly string[],
  opts: { references?: boolean; platformFees?: boolean } = {},
): Promise<({ ok: true } & MoneyRows) | { ok: false }> {
  const withRefs = opts.references === true;
  const ref = (reference: string | null | undefined, via?: MoneyVia) => (withRefs ? { reference: reference ?? null, ...(via ? { via } : {}) } : {});
  if (ids.length === 0) return { ok: true, cardRows: [], settlementRows: [], legacyFeeRows: [] };
  const [sessions, bills, externals, refunds, reviews] = await Promise.all([
    readStatementChunks<{ id: string; appointment_id: string | null }>(ids, (chunk) =>
      supabase.from("sessions").select("id, appointment_id").eq("studio_id", studioId).in("appointment_id", chunk),
    ),
    readStatementChunks<{ appointment_id: string; total_cents: number | null; currency: string | null }>(ids, (chunk) =>
      supabase.from("visit_bills").select("appointment_id, total_cents, currency").eq("studio_id", studioId).is("superseded_at", null).in("appointment_id", chunk),
    ),
    readStatementChunks<{ id: string; appointment_id: string; method: string; amount_cents: number | null; currency: string | null; state: string }>(ids, (chunk) =>
      supabase.from("visit_external_payments").select("id, appointment_id, method, amount_cents, currency, state").eq("studio_id", studioId).in("appointment_id", chunk),
    ),
    readStatementChunks<{ id: string; stripe_refund_id: string | null; external_payment_id: string | null; appointment_id: string | null; attempt_id: string | null; amount_cents: number | null; currency: string | null; status: string; legacy: boolean; kind: string }>(ids, (chunk) =>
      supabase
        .from("payment_refunds")
        .select("id, stripe_refund_id, external_payment_id, appointment_id, attempt_id, amount_cents, currency, status, legacy, kind")
        .eq("studio_id", studioId)
        .in("appointment_id", chunk),
    ),
    readStatementChunks<{ appointment_id: string | null; attempt_id: string | null; amount_cents: number | null; currency: string | null }>(ids, (chunk) =>
      supabase.from("payment_refund_reviews").select("appointment_id, attempt_id, amount_cents, currency").eq("studio_id", studioId).is("resolved_at", null).in("appointment_id", chunk),
    ),
  ]);
  if (!sessions.ok || !bills.ok || !externals.ok || !refunds.ok || !reviews.ok) return { ok: false };
  const sessionToAppt = new Map<string, string>();
  for (const s of sessions.rows) if (s.appointment_id) sessionToAppt.set(s.id, s.appointment_id);
  const ledgerRows: AssembleSettlementRow[] = [];
  const externalMethodById = withRefs && refunds.rows.some((r) => r.external_payment_id) ? new Map<string, string>() : null;
  for (const e of externals.rows) {
    if (externalMethodById && !externalMethodById.has(e.id)) externalMethodById.set(e.id, e.method);
    if (e.state === "voided") continue;
    ledgerRows.push({ appointmentId: e.appointment_id, method: e.state === "confirmed" ? e.method : "still_owes", amountCents: e.amount_cents, currency: e.currency, quotedAmountCents: null, ...ref(e.id, EXTERNAL_VIA[e.method]) });
  }
  const treatmentCards = (read: (columns: string) => PromiseLike<{ data: CardDb[] | null; error: unknown }>) =>
    opts.platformFees === true ? readWithPlatformFee(CARD_COLS, "platform_fee_cents, platform_fee_refunded_cents, platform_fee_returns, platform_fee_checked_at", read) : read(CARD_COLS);
  const [feeCards, sessionCardsBySession, sessionCardsByAppt, settlements, legacy] = await Promise.all([
    readStatementChunks<CardDb>(ids, (chunk) =>
      supabase.from("payment_charge_attempts").select(CARD_COLS).eq("studio_id", studioId).in("charge_reason", FEE_REASONS).in("appointment_id", chunk),
    ),
    sessionToAppt.size === 0
      ? Promise.resolve({ ok: true as const, rows: [] as CardDb[] })
      : readStatementChunks<CardDb>([...sessionToAppt.keys()], (chunk) =>
          treatmentCards((columns) => supabase.from("payment_charge_attempts").select<string, CardDb>(columns).eq("studio_id", studioId).eq("charge_reason", "session_payment").in("session_id", chunk)),
        ),
    readStatementChunks<CardDb>(ids, (chunk) =>
      treatmentCards((columns) => supabase.from("payment_charge_attempts").select<string, CardDb>(columns).eq("studio_id", studioId).eq("charge_reason", "session_payment").in("appointment_id", chunk)),
    ),
    readStatementChunks<{ id: string; appointment_id: string; method: string; amount_cents: number | null; currency: string | null; quoted_amount_cents: number | null }>(ids, (chunk) =>
      supabase
        .from("appointment_settlements")
        .select("id, appointment_id, method, amount_cents, currency, quoted_amount_cents")
        .eq("studio_id", studioId)
        .is("superseded_at", null)
        .in("appointment_id", chunk),
    ),
    readStatementChunks<{ appointment_id: string; status: string | null; amount_cents: number | null; currency: string | null; stripe_livemode: boolean | null }>(ids, (chunk) =>
      supabase.from("manual_fee_charge_attempts").select("appointment_id, status, amount_cents, currency, stripe_livemode").eq("studio_id", studioId).in("appointment_id", chunk),
    ),
  ]);
  if (!feeCards.ok || !sessionCardsBySession.ok || !sessionCardsByAppt.ok || !settlements.ok || !legacy.ok) return { ok: false };
  const sessionCards = { rows: [...new Map([...sessionCardsBySession.rows, ...sessionCardsByAppt.rows].map((r) => [r.id, r] as const)).values()] };

  const liveAttempt = new Set<string>([...feeCards.rows, ...sessionCards.rows].filter((r) => r.stripe_livemode === true).map((r) => r.id));
  const refundsByAppointment = refunds.rows.length ? Map.groupBy(refunds.rows, (r) => r.appointment_id) : null;
  const reducedOf = (appointmentId: string) => refundsByAppointment?.get(appointmentId)
    ?.filter((r) => !r.legacy && !(r.attempt_id && !liveAttempt.has(r.attempt_id)) && r.kind === "price_reduction" && r.status === "succeeded")
    .reduce((n, r) => n + (r.amount_cents ?? 0), 0) ?? 0;
  for (const b of bills.rows) ledgerRows.push({ appointmentId: b.appointment_id, method: "bill_total", amountCents: null, currency: b.currency, quotedAmountCents: b.total_cents, reducedCents: reducedOf(b.appointment_id) });
  const reasonOf = new Map([...feeCards.rows, ...sessionCards.rows].map((c) => [c.id, c.charge_reason] as const));
  const chargeKind = (reason: string | null | undefined): RefundOf | undefined => (reason === "session_payment" ? "treatment" : FEE_REASONS.includes(reason ?? "") ? "fee" : undefined);
  const placed = (of: RefundOf | undefined) => (of ? { refundOf: of } : {});
  const splitRefundedAttempts = new Set<string>();
  for (const r of refunds.rows) if (!r.legacy && r.attempt_id && r.status !== "failed") splitRefundedAttempts.add(r.attempt_id);
  for (const r of refunds.rows) {
    if (r.attempt_id && !liveAttempt.has(r.attempt_id)) continue;
    if (r.legacy || r.status === "failed" || !r.appointment_id) continue;
    const refundVia: MoneyVia = r.attempt_id ? "card" : EXTERNAL_VIA[(r.external_payment_id ? externalMethodById?.get(r.external_payment_id) : undefined) ?? ""] ?? "other";
    ledgerRows.push({ appointmentId: r.appointment_id, method: r.status === "succeeded" ? "partial_refund" : "refund_in_flight", amountCents: r.amount_cents, currency: r.currency, quotedAmountCents: null, ...(r.status === "succeeded" ? {} : { pendingCents: r.amount_cents ?? 0 }), ...placed(r.attempt_id ? chargeKind(reasonOf.get(r.attempt_id)) : r.external_payment_id ? "treatment" : undefined), ...ref(r.stripe_refund_id ?? r.id, refundVia) });
  }

  for (const rv of reviews.rows) {
    if (rv.attempt_id && !liveAttempt.has(rv.attempt_id)) continue;
    if (rv.appointment_id) ledgerRows.push({ appointmentId: rv.appointment_id, method: "refund_in_flight", amountCents: rv.amount_cents, currency: rv.currency, quotedAmountCents: null, pendingCents: rv.amount_cents ?? 0 });
  }
  const cardRows: StatementCardRow[] = [];
  const refundsByAttempt = splitRefundedAttempts.size ? Map.groupBy(refunds.rows, (r) => r.attempt_id) : null;
  for (const r of [...new Map([...feeCards.rows, ...sessionCards.rows].map((x) => [x.id, x] as const)).values()]) {
    const appointmentId = r.appointment_id ?? (r.session_id ? sessionToAppt.get(r.session_id) ?? null : null);
    if (!appointmentId) continue;
    if (liveAttempt.has(r.id) && splitRefundedAttempts.has(r.id) && r.status === "succeeded" && typeof r.amount_cents === "number") {
      const mine = refundsByAttempt?.get(r.id)?.filter((x) => !x.legacy) ?? [];
      const gap = aggregateRefundGaps(
        { id: r.id, amountCents: r.amount_cents, refundStatus: r.refund_status, refundAmountCents: r.refund_amount_cents },
        mine.filter((x) => x.status === "succeeded").reduce((n, x) => n + (x.amount_cents ?? 0), 0), mine.filter((x) => x.status === "pending_stripe").reduce((n, x) => n + (x.amount_cents ?? 0), 0),
      );
      if (gap.succeededGapCents > 0) ledgerRows.push({ appointmentId, method: "partial_refund", amountCents: gap.succeededGapCents, currency: r.currency, quotedAmountCents: null, ...placed(chargeKind(r.charge_reason)), ...ref(r.stripe_refund_id ?? r.stripe_payment_intent_id ?? r.id, "card") });
      if (gap.pendingGapCents > 0) ledgerRows.push({ appointmentId, method: "refund_in_flight", amountCents: gap.pendingGapCents, currency: r.currency, quotedAmountCents: null, pendingCents: gap.pendingGapCents });
    }
    cardRows.push({
      appointmentId,
      chargeReason: r.charge_reason,
      status: r.status,
      amountCents: r.amount_cents,
      currency: r.currency,
      refundStatus: splitRefundedAttempts.has(r.id) ? null : r.refund_status,
      refundAmountCents: splitRefundedAttempts.has(r.id) ? null : r.refund_amount_cents,
      providerRefundStatus: splitRefundedAttempts.has(r.id) ? null : r.stripe_refund_status,
      stripeRefundId: splitRefundedAttempts.has(r.id) ? null : r.stripe_refund_id,
      cumulativeFullRefundVerified: !splitRefundedAttempts.has(r.id) && typeof r.stripe_charge_refund_event_id === "string" && r.stripe_charge_refund_event_id.length > 0,
      stripeLivemode: r.stripe_livemode,
      inBill: typeof r.visit_bill_id === "string" && r.visit_bill_id.length > 0,
      ...(typeof r.platform_fee_cents === "number" && r.status === "succeeded" && r.stripe_livemode === true
        ? { platformFee: statementPlatformFee({ ...r, platform_fee_cents: r.platform_fee_cents }) }
        : {}),
      ...ref(r.stripe_payment_intent_id ?? r.id),
      ...(withRefs ? { refundReference: splitRefundedAttempts.has(r.id) ? null : r.stripe_refund_id } : {}),
    });
  }
  return {
    ok: true,
    cardRows,
    settlementRows: [...ledgerRows, ...settlements.rows.map((r) => ({ appointmentId: r.appointment_id, method: r.method, amountCents: r.amount_cents, currency: r.currency, quotedAmountCents: r.quoted_amount_cents, ...ref(r.id, EXTERNAL_VIA[r.method]) }))],
    legacyFeeRows: legacy.rows.map((r) => ({ appointmentId: r.appointment_id, status: r.status, amountCents: r.amount_cents, currency: r.currency, stripeLivemode: r.stripe_livemode })),
  };
}

export async function readVisitNames(
  supabase: SupabaseClient,
  studioId: string,
  appts: readonly AssembleAppointment[],
): Promise<{ serviceNames: Map<string, string>; practitionerNames: Map<string, string> }> {
  const serviceIds = [...new Set(appts.map((a) => a.serviceId).filter(Boolean))] as string[];
  const practitionerIds = [...new Set(appts.map((a) => a.practitionerId).filter(Boolean))] as string[];
  const [svc, prac] = await Promise.all([
    readStatementChunks<{ id: string; name: string }>(serviceIds, (chunk) =>
      supabase.from("services").select("id, name").eq("studio_id", studioId).in("id", chunk),
    ),
    readStatementChunks<{ id: string; display_name: string | null }>(practitionerIds, (chunk) =>
      supabase.from("practitioners").select("id, display_name").eq("studio_id", studioId).in("id", chunk),
    ),
  ]);
  const serviceNames = new Map<string, string>(svc.ok ? svc.rows.map((s) => [s.id, s.name]) : []);
  const practitionerNames = new Map<string, string>();
  if (prac.ok) for (const r of prac.rows) if (r.display_name && r.display_name.trim()) practitionerNames.set(r.id, r.display_name.trim());
  return { serviceNames, practitionerNames };
}
