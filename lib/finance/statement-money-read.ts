import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { readInChunks, type ChunkRead } from "@/lib/dashboard/in-chunks";
import { aggregateRefundGaps } from "@/lib/billing/visit-payments-core";

import type { MoneyVia, StatementCardRow, StatementLegacyFeeRow } from "./statement";
import type { AssembleAppointment, AssembleSettlementRow } from "./statement-document-assemble";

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
    if (error) return { ok: false, reason: "read_failed" };
    const got = (data ?? []) as unknown as ApptDb[];
    if (got.length > PAGE) return { ok: false, reason: "read_failed" };
    rows.push(...got);
    if (got.length < PAGE) break;
    const last = got[got.length - 1];
    cursor = { startsAt: last.starts_at, id: last.id };
  }
  if (scope.clientId && rows.some((a) => a.client_id !== scope.clientId)) return { ok: false, reason: "read_failed" };
  return toAssembleAppointments(rows);
}

function toAssembleAppointments(rows: readonly ApptDb[]): { ok: true; rows: AssembleAppointment[] } | { ok: false; reason: "read_failed" } {
  const seen = new Set<string>();
  for (const a of rows) {
    if (seen.has(a.id) || !a.client_id) return { ok: false, reason: "read_failed" };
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

export async function readAppointmentsWithMoneyBetween(
  supabase: SupabaseClient,
  studioId: string,
  window: { startUtc: string; endUtc: string },
): Promise<{ ok: true; rows: AssembleAppointment[] } | { ok: false; reason: "read_failed" | "too_many_appointments" }> {
  const within = (...cols: string[]) => cols.map((c) => `and(${c}.gte."${window.startUtc}",${c}.lt."${window.endUtc}")`).join(",");
  const paged = async (table: string, cols: string, filter: string) => {
    const rows: { appointment_id: string | null; session_id?: string | null }[] = [];
    for (let page = 0; ; page++) {
      if (page >= MAX_PAGES) return { ok: false as const, reason: "too_many_appointments" as const };
      const { data, error } = await supabase.from(table).select(cols).eq("studio_id", studioId).or(filter).order("id", { ascending: true }).range(page * PAGE, page * PAGE + PAGE - 1);
      if (error) return { ok: false as const, reason: "read_failed" as const };
      const got = (data ?? []) as unknown as typeof rows;
      rows.push(...got);
      if (got.length < PAGE) return { ok: true as const, rows };
    }
  };
  const reads = await Promise.all([
    paged("visit_external_payments", "id, appointment_id", within("confirmed_at", "recorded_at")),
    paged("payment_refunds", "id, appointment_id", within("confirmed_at", "requested_at")),
    paged("appointment_settlements", "id, appointment_id", within("recorded_at")),
    paged("payment_charge_attempts", "id, appointment_id, session_id", within("charged_at", "created_at", "refunded_at")),
  ]);
  for (const r of reads) if (!r.ok) return r;
  const found = reads.flatMap((r) => (r.ok ? r.rows : []));
  const ids = new Set<string>();
  for (const r of found) if (r.appointment_id) ids.add(r.appointment_id);
  const sessionIds = [...new Set(found.filter((r) => !r.appointment_id && r.session_id).map((r) => r.session_id as string))];
  if (sessionIds.length > 0) {
    const sessions = await readInChunks<{ id: string; appointment_id: string | null }>(sessionIds, (chunk) =>
      supabase.from("sessions").select("id, appointment_id").eq("studio_id", studioId).in("id", chunk),
    );
    if (!sessions.ok) return { ok: false, reason: "read_failed" };
    for (const x of sessions.rows) if (x.appointment_id) ids.add(x.appointment_id);
  }
  if (ids.size > APPOINTMENT_READ_CAP) return { ok: false, reason: "too_many_appointments" };
  if (ids.size === 0) return { ok: true, rows: [] };
  const appts = await readInChunks<ApptDb>([...ids], (chunk) =>
    supabase.from("appointments").select("id, client_id, starts_at, status, practitioner_id, service_id, duration_minutes").eq("studio_id", studioId).in("id", chunk),
  );
  if (!appts.ok) return { ok: false, reason: "read_failed" };
  const mapped = toAssembleAppointments(appts.rows);
  if (!mapped.ok) return mapped;
  return { ok: true, rows: [...mapped.rows].sort((a, b) => a.startsAt.localeCompare(b.startsAt) || a.id.localeCompare(b.id)) };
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
  charged_at?: string | null;
  created_at?: string | null;
  refunded_at?: string | null;
};
const CARD_COLS =
  "id, charge_reason, status, amount_cents, currency, refund_status, refund_amount_cents, stripe_refund_status, stripe_refund_id, stripe_charge_refund_event_id, stripe_livemode, appointment_id, session_id, visit_bill_id, stripe_payment_intent_id";
const EXTERNAL_VIA: Record<string, MoneyVia> = { paid_cash: "cash", paid_e_transfer: "e_transfer", paid_other_external: "other" };

type ExternalDb = { id: string; appointment_id: string; method: string; amount_cents: number | null; currency: string | null; state: string; recorded_at?: string | null; confirmed_at?: string | null };
type RefundDb = { id: string; stripe_refund_id: string | null; external_payment_id: string | null; appointment_id: string | null; attempt_id: string | null; amount_cents: number | null; currency: string | null; status: string; legacy: boolean; kind: string; requested_at?: string | null; confirmed_at?: string | null };
type SettlementDb = { id: string; appointment_id: string; method: string; amount_cents: number | null; currency: string | null; quoted_amount_cents: number | null; recorded_at?: string | null };

export type MoneyRows = { cardRows: StatementCardRow[]; settlementRows: AssembleSettlementRow[]; legacyFeeRows: StatementLegacyFeeRow[] };

export async function readMoneyForAppointments(
  supabase: SupabaseClient,
  studioId: string,
  ids: readonly string[],
  opts: { references?: boolean; timestamps?: boolean } = {},
): Promise<({ ok: true } & MoneyRows) | { ok: false }> {
  const withRefs = opts.references === true;
  const withTimes = opts.timestamps === true;
  const ref = (reference: string | null | undefined, via?: MoneyVia) => (withRefs ? { reference: reference ?? null, ...(via ? { via } : {}) } : {});
  const when = (at: string | null | undefined) => (withTimes ? { at: at ?? null } : {});
  const times = (cols: string) => (withTimes ? `, ${cols}` : "");
  const cardCols = `${CARD_COLS}${times("charged_at, created_at, refunded_at")}`;
  const externalCols: string = `id, appointment_id, method, amount_cents, currency, state${times("recorded_at, confirmed_at")}`;
  const refundCols: string = `id, stripe_refund_id, external_payment_id, appointment_id, attempt_id, amount_cents, currency, status, legacy, kind${times("requested_at, confirmed_at")}`;
  const settlementCols: string = `id, appointment_id, method, amount_cents, currency, quoted_amount_cents${times("recorded_at")}`;
  if (ids.length === 0) return { ok: true, cardRows: [], settlementRows: [], legacyFeeRows: [] };
  const sessions = await readInChunks<{ id: string; appointment_id: string | null }>(ids, (chunk) =>
    supabase.from("sessions").select("id, appointment_id").eq("studio_id", studioId).in("appointment_id", chunk),
  );
  if (!sessions.ok) return { ok: false };
  const sessionToAppt = new Map<string, string>();
  for (const s of sessions.rows) if (s.appointment_id) sessionToAppt.set(s.id, s.appointment_id);

  const [bills, externals, refunds, reviews] = await Promise.all([
    readInChunks<{ appointment_id: string; total_cents: number | null; currency: string | null }>(ids, (chunk) =>
      supabase.from("visit_bills").select("appointment_id, total_cents, currency").eq("studio_id", studioId).is("superseded_at", null).in("appointment_id", chunk),
    ),
    readInChunks<ExternalDb>(ids, (chunk) =>
      supabase.from("visit_external_payments").select(externalCols).eq("studio_id", studioId).in("appointment_id", chunk) as unknown as PromiseLike<ChunkRead<ExternalDb>>,
    ),
    readInChunks<RefundDb>(ids, (chunk) =>
      supabase.from("payment_refunds").select(refundCols).eq("studio_id", studioId).in("appointment_id", chunk) as unknown as PromiseLike<ChunkRead<RefundDb>>,
    ),
    readInChunks<{ appointment_id: string | null; attempt_id: string | null; amount_cents: number | null; currency: string | null }>(ids, (chunk) =>
      supabase.from("payment_refund_reviews").select("appointment_id, attempt_id, amount_cents, currency").eq("studio_id", studioId).is("resolved_at", null).in("appointment_id", chunk),
    ),
  ]);
  if (!bills.ok || !externals.ok || !refunds.ok || !reviews.ok) return { ok: false };
  const ledgerRows: AssembleSettlementRow[] = [];
  for (const e of externals.rows) {
    if (e.state === "voided") continue;
    ledgerRows.push({ appointmentId: e.appointment_id, method: e.state === "confirmed" ? e.method : "still_owes", amountCents: e.amount_cents, currency: e.currency, quotedAmountCents: null, ...ref(e.id, EXTERNAL_VIA[e.method]), ...when(e.confirmed_at ?? e.recorded_at) });
  }
  const [feeCards, sessionCardsBySession, sessionCardsByAppt, settlements, legacy] = await Promise.all([
    readInChunks<CardDb>(ids, (chunk) =>
      supabase.from("payment_charge_attempts").select(cardCols).eq("studio_id", studioId).in("charge_reason", FEE_REASONS).in("appointment_id", chunk) as unknown as PromiseLike<ChunkRead<CardDb>>,
    ),
    sessionToAppt.size === 0
      ? Promise.resolve({ ok: true as const, rows: [] as CardDb[] })
      : readInChunks<CardDb>([...sessionToAppt.keys()], (chunk) =>
          supabase.from("payment_charge_attempts").select(cardCols).eq("studio_id", studioId).eq("charge_reason", "session_payment").in("session_id", chunk) as unknown as PromiseLike<ChunkRead<CardDb>>,
        ),
    readInChunks<CardDb>(ids, (chunk) =>
      supabase.from("payment_charge_attempts").select(cardCols).eq("studio_id", studioId).eq("charge_reason", "session_payment").in("appointment_id", chunk) as unknown as PromiseLike<ChunkRead<CardDb>>,
    ),
    readInChunks<SettlementDb>(ids, (chunk) =>
      supabase.from("appointment_settlements").select(settlementCols).eq("studio_id", studioId).is("superseded_at", null).in("appointment_id", chunk) as unknown as PromiseLike<ChunkRead<SettlementDb>>,
    ),
    readInChunks<{ appointment_id: string; status: string | null; amount_cents: number | null; currency: string | null; stripe_livemode: boolean | null }>(ids, (chunk) =>
      supabase.from("manual_fee_charge_attempts").select("appointment_id, status, amount_cents, currency, stripe_livemode").eq("studio_id", studioId).in("appointment_id", chunk),
    ),
  ]);
  if (!feeCards.ok || !sessionCardsBySession.ok || !sessionCardsByAppt.ok || !settlements.ok || !legacy.ok) return { ok: false };
  const sessionCards = { rows: [...new Map([...sessionCardsBySession.rows, ...sessionCardsByAppt.rows].map((r) => [r.id, r] as const)).values()] };

  const liveAttempt = new Set<string>([...feeCards.rows, ...sessionCards.rows].filter((r) => r.stripe_livemode === true).map((r) => r.id));
  const reducedOf = (appointmentId: string) => refunds.rows.filter((r) => r.appointment_id === appointmentId && !r.legacy && !(r.attempt_id && !liveAttempt.has(r.attempt_id)) && r.kind === "price_reduction" && r.status === "succeeded").reduce((n, r) => n + (r.amount_cents ?? 0), 0);
  for (const b of bills.rows) ledgerRows.push({ appointmentId: b.appointment_id, method: "bill_total", amountCents: null, currency: b.currency, quotedAmountCents: b.total_cents, reducedCents: reducedOf(b.appointment_id) });
  const splitRefundedAttempts = new Set<string>();
  for (const r of refunds.rows) if (!r.legacy && r.attempt_id && r.status !== "failed") splitRefundedAttempts.add(r.attempt_id);
  for (const r of refunds.rows) {
    if (r.attempt_id && !liveAttempt.has(r.attempt_id)) continue;
    if (r.legacy || r.status === "failed" || !r.appointment_id) continue;
    const refundVia: MoneyVia = r.attempt_id ? "card" : EXTERNAL_VIA[(r.external_payment_id ? externals.rows.find((e) => e.id === r.external_payment_id)?.method : undefined) ?? ""] ?? "other";
    ledgerRows.push({ appointmentId: r.appointment_id, method: r.status === "succeeded" ? "partial_refund" : "refund_in_flight", amountCents: r.amount_cents, currency: r.currency, quotedAmountCents: null, ...(r.status === "succeeded" ? {} : { pendingCents: r.amount_cents ?? 0 }), ...ref(r.stripe_refund_id ?? r.id, refundVia), ...when(r.confirmed_at ?? r.requested_at) });
  }

  for (const rv of reviews.rows) {
    if (rv.attempt_id && !liveAttempt.has(rv.attempt_id)) continue;
    if (rv.appointment_id) ledgerRows.push({ appointmentId: rv.appointment_id, method: "refund_in_flight", amountCents: rv.amount_cents, currency: rv.currency, quotedAmountCents: null, pendingCents: rv.amount_cents ?? 0 });
  }
  const cardRows: StatementCardRow[] = [];
  for (const r of [...new Map([...feeCards.rows, ...sessionCards.rows].map((x) => [x.id, x] as const)).values()]) {
    const appointmentId = r.appointment_id ?? (r.session_id ? sessionToAppt.get(r.session_id) ?? null : null);
    if (!appointmentId) continue;
    if (liveAttempt.has(r.id) && splitRefundedAttempts.has(r.id) && r.status === "succeeded" && typeof r.amount_cents === "number") {
      const mine = refunds.rows.filter((x) => x.attempt_id === r.id && !x.legacy);
      const gap = aggregateRefundGaps(
        { id: r.id, amountCents: r.amount_cents, refundStatus: r.refund_status, refundAmountCents: r.refund_amount_cents },
        mine.filter((x) => x.status === "succeeded").reduce((n, x) => n + (x.amount_cents ?? 0), 0), mine.filter((x) => x.status === "pending_stripe").reduce((n, x) => n + (x.amount_cents ?? 0), 0),
      );
      if (gap.succeededGapCents > 0) ledgerRows.push({ appointmentId, method: "partial_refund", amountCents: gap.succeededGapCents, currency: r.currency, quotedAmountCents: null, ...ref(r.stripe_refund_id ?? r.stripe_payment_intent_id ?? r.id, "card"), ...when(r.refunded_at) });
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
      ...ref(r.stripe_payment_intent_id ?? r.id),
      ...(withRefs ? { refundReference: splitRefundedAttempts.has(r.id) ? null : r.stripe_refund_id } : {}),
      ...(withTimes ? { at: r.charged_at ?? r.created_at ?? null, refundAt: r.refunded_at ?? null } : {}),
    });
  }
  return {
    ok: true,
    cardRows,
    settlementRows: [...ledgerRows, ...settlements.rows.map((r) => ({ appointmentId: r.appointment_id, method: r.method, amountCents: r.amount_cents, currency: r.currency, quotedAmountCents: r.quoted_amount_cents, ...ref(r.id, EXTERNAL_VIA[r.method]), ...when(r.recorded_at) }))],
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
  const svc = serviceIds.length
    ? await readInChunks<{ id: string; name: string }>(serviceIds, (chunk) => supabase.from("services").select("id, name").eq("studio_id", studioId).in("id", chunk))
    : { ok: true as const, rows: [] as { id: string; name: string }[] };
  const prac = practitionerIds.length
    ? await readInChunks<{ id: string; display_name: string | null }>(practitionerIds, (chunk) => supabase.from("practitioners").select("id, display_name").eq("studio_id", studioId).in("id", chunk))
    : { ok: true as const, rows: [] as { id: string; display_name: string | null }[] };
  const serviceNames = new Map<string, string>(svc.ok ? svc.rows.map((s) => [s.id, s.name]) : []);
  const practitionerNames = new Map<string, string>();
  if (prac.ok) for (const r of prac.rows) if (r.display_name && r.display_name.trim()) practitionerNames.set(r.id, r.display_name.trim());
  return { serviceNames, practitionerNames };
}
