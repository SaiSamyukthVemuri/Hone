import "server-only";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { createClient } from "@/lib/supabase/server";
import { readStudioLive } from "@/lib/billing/studio-live";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { aggregateRefundGaps, keepsRefundForBilledVisit, splitMoneyFound, visitBalance } from "@/lib/billing/visit-payments-core";
import { readRefundFailureReviews } from "@/lib/billing/refund-failure-reviews";
import type {
  EarlierCardPayment, ExternalMethod, LedgerBill, LedgerCard, LedgerExternal, LedgerRefund, LedgerReview, VisitCurrency, VisitLedger,
} from "@/lib/billing/visit-payments-core";

export const SPLIT_PAYMENTS_KEY = "split_payments";

export async function splitPaymentsEnabled(studioId: string): Promise<boolean> {
  try {
    const { data, error } = await createAdminClient().rpc("platform_rollout_enabled_for", { p_key: SPLIT_PAYMENTS_KEY, p_studio: studioId });
    return !error && data === true;
  } catch {
    return false;
  }
}

export async function visitIsBilled(studioId: string, appointmentId: string): Promise<boolean> {
  try {
    const r = await (await createClient()).from("visit_bills").select("id").eq("studio_id", studioId).eq("appointment_id", appointmentId).is("superseded_at", null).limit(1);
    return !!r.error || (r.data?.length ?? 0) > 0;
  } catch {
    return true;
  }
}

export async function visitHasSplitMoney(studioId: string, appointmentId: string, practitioner: { role: string | null; active?: boolean | null; studio_id?: string | null }): Promise<boolean> {
  // Security: ownership comes from the loaded practitioner row, not the anon-executable ownership RPC.
  const isOwner = practitioner.role === "owner" && practitioner.active !== false && (practitioner.studio_id === undefined || practitioner.studio_id === null || practitioner.studio_id === studioId);
  try {
    const supabase = await createClient();
    const admin = createAdminClient();
    const [bill, external, card] = await Promise.all([
      supabase.from("visit_bills").select("id").eq("studio_id", studioId).eq("appointment_id", appointmentId).is("superseded_at", null).limit(1),
      supabase.from("visit_external_payments").select("id").eq("studio_id", studioId).eq("appointment_id", appointmentId).limit(1),
      admin.from("payment_charge_attempts").select("id").eq("studio_id", studioId).eq("appointment_id", appointmentId).not("visit_bill_id", "is", null).limit(1),
    ]);
    return splitMoneyFound({ owner: { data: isOwner }, bill, external, card });
  } catch {
    return true;
  }
}

const ccy = (v: unknown): VisitCurrency | null => (v === "cad" || v === "usd" ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export type LedgerLoad = { ok: true; ledger: VisitLedger } | { ok: false };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Constraint: a card charge from before the bill stays in history, outside the bill's money (HON-206).
async function loadEarlierCardPayments(studioId: string, appointmentId: string): Promise<EarlierCardPayment[] | null> {
  if (!UUID.test(appointmentId)) return [];
  const admin = createAdminClient();
  const sessions = await admin.from("sessions").select("id").eq("studio_id", studioId).eq("appointment_id", appointmentId);
  if (sessions.error) return null;
  const ids = ((sessions.data ?? []) as Record<string, unknown>[]).flatMap((r) => (typeof r.id === "string" && UUID.test(r.id) ? [r.id] : []));
  const rows = await admin.from("payment_charge_attempts")
    .select("id, amount_cents, charged_at, created_at, refund_status, refund_amount_cents, refunded_at, stripe_livemode")
    .eq("studio_id", studioId).eq("charge_reason", "session_payment").eq("status", "succeeded").is("visit_bill_id", null)
    .or(ids.length > 0 ? `appointment_id.eq.${appointmentId},session_id.in.(${ids.join(",")})` : `appointment_id.eq.${appointmentId}`)
    .order("created_at");
  if (rows.error) return null;
  const out: EarlierCardPayment[] = [];
  for (const r of (rows.data ?? []) as Record<string, unknown>[]) {
    if (typeof r.id !== "string" || num(r.amount_cents) === null) return null;
    out.push({
      id: r.id, amountCents: r.amount_cents as number, chargedAt: String(r.charged_at ?? r.created_at),
      refundStatus: typeof r.refund_status === "string" ? r.refund_status : null, refundAmountCents: num(r.refund_amount_cents),
      refundedAt: typeof r.refunded_at === "string" ? r.refunded_at : null, ...(r.stripe_livemode !== true ? { test: true } : {}),
    });
  }
  return out;
}

function matchesVisitPosition(ledger: VisitLedger, position: Record<string, unknown>): boolean {
  const balance = visitBalance({ ...ledger, cardAssumesLive: false });
  return balance !== null && balance.totalCents === position.total_cents
    && balance.confirmedCents === position.confirmed_cents && balance.pendingCents === position.pending_cents
    && balance.cardCents === position.card_cents && balance.refundedCents === position.refunded_cents
    && balance.collectableCents === position.outstanding_cents && balance.cardCollectableCents === position.test_card_room_cents;
}

export async function loadVisitLedger(studioId: string, appointmentId: string): Promise<LedgerLoad> {
  try {
    const supabase = await createClient();
    const [bills, externals, refunds, cards, openReviews, liveProbe, earlier] = await Promise.all([
      supabase.from("visit_bills").select("id, total_cents, currency, reference_fee_cents, fee_adjustment_reason, created_at")
        .eq("studio_id", studioId).eq("appointment_id", appointmentId).is("superseded_at", null).maybeSingle(),
      supabase.from("visit_external_payments").select("id, method, amount_cents, state, recorded_at, note")
        .eq("studio_id", studioId).eq("appointment_id", appointmentId).order("recorded_at"),
      supabase.from("payment_refunds").select("id, amount_cents, kind, status, attempt_id, external_payment_id, requested_at, platform_fee_returned_cents, legacy, source")
        .eq("studio_id", studioId).eq("appointment_id", appointmentId).order("requested_at"),
      createAdminClient().from("payment_charge_attempts").select("id, amount_cents, status, created_at, receipt_sent_at, refund_status, refund_amount_cents, stripe_livemode")
        .eq("studio_id", studioId).eq("appointment_id", appointmentId).eq("charge_reason", "session_payment").not("visit_bill_id", "is", null).order("created_at"),
      supabase.from("payment_refund_reviews").select("id, amount_cents, stripe_refund_status")
        .eq("studio_id", studioId).eq("appointment_id", appointmentId).is("resolved_at", null).order("opened_at"),
      readStudioLive(createAdminClient(), studioId),
      loadEarlierCardPayments(studioId, appointmentId),
    ]);
    if (bills.error || externals.error || refunds.error || cards.error || openReviews.error) return { ok: false };
    const anyFailed = ((refunds.data ?? []) as Record<string, unknown>[]).some((r) => r.status === "failed");
    // Constraint: a price reduction versions the bill. Read the current position after the ledger details.
    const [position, marks] = await Promise.all([
      supabase.rpc("get_visit_payment_position", { p_studio_id: studioId, p_appointment_id: appointmentId }),
      readRefundFailureReviews(supabase, studioId, anyFailed ? [appointmentId] : []),
    ]);
    if (position.error || !marks.ok) return { ok: false };

    let bill: LedgerBill | null = null;
    if (bills.data) {
      const b = bills.data as Record<string, unknown>;
      const c = ccy(b.currency);
      if (typeof b.id !== "string" || num(b.total_cents) === null || !c) return { ok: false };
      bill = {
        id: b.id, totalCents: b.total_cents as number, currency: c, createdAt: String(b.created_at),
        referenceFeeCents: num(b.reference_fee_cents), feeAdjustmentReason: typeof b.fee_adjustment_reason === "string" ? b.fee_adjustment_reason : null,
      };
    }
    const ext: LedgerExternal[] = [];
    for (const r of (externals.data ?? []) as Record<string, unknown>[]) {
      if (typeof r.id !== "string" || num(r.amount_cents) === null) return { ok: false };
      ext.push({
        kind: "external", id: r.id, method: r.method as ExternalMethod, amountCents: r.amount_cents as number,
        state: r.state as LedgerExternal["state"], at: String(r.recorded_at), note: typeof r.note === "string" ? r.note : null,
      });
    }
    const testAttempts = new Set<string>(((cards.data ?? []) as Record<string, unknown>[]).flatMap((c) => (typeof c.id === "string" && c.stripe_livemode !== true ? [c.id] : [])));
    const billedAttempts = new Set<string>(((cards.data ?? []) as Record<string, unknown>[]).flatMap((c) => (typeof c.id === "string" ? [c.id] : [])));
    const refs: LedgerRefund[] = [];
    for (const r of (refunds.data ?? []) as Record<string, unknown>[]) {
      if (typeof r.id !== "string" || num(r.amount_cents) === null) return { ok: false };
      if (!keepsRefundForBilledVisit({ legacy: r.legacy === true, attemptId: typeof r.attempt_id === "string" ? r.attempt_id : null }, billedAttempts)) continue;
      refs.push({
        id: r.id, amountCents: r.amount_cents as number, kind: r.kind as LedgerRefund["kind"], status: r.status as LedgerRefund["status"],
        attemptId: typeof r.attempt_id === "string" ? r.attempt_id : null, externalPaymentId: typeof r.external_payment_id === "string" ? r.external_payment_id : null,
        reason: "", observed: r.source === "stripe_dashboard", at: String(r.requested_at), platformFeeReturnedCents: num(r.platform_fee_returned_cents),
        ...(typeof r.attempt_id === "string" && testAttempts.has(r.attempt_id) ? { test: true } : {}),
        ...(marks.byRefund.has(r.id) ? { reviewed: marks.byRefund.get(r.id) } : {}),
      });
    }
    for (const c of (cards.data ?? []) as Record<string, unknown>[]) {
      if (typeof c.id !== "string" || c.status !== "succeeded" || num(c.amount_cents) === null) continue;
      const mine = refs.filter((r) => r.attemptId === c.id);
      const gap = aggregateRefundGaps(
        { id: c.id, amountCents: c.amount_cents as number, refundStatus: typeof c.refund_status === "string" ? c.refund_status : null, refundAmountCents: num(c.refund_amount_cents) },
        mine.filter((r) => r.status === "succeeded").reduce((a, r) => a + r.amountCents, 0), mine.filter((r) => r.status === "pending_stripe").reduce((a, r) => a + r.amountCents, 0),
      );
      const at = String(c.created_at);
      if (gap.succeededGapCents > 0) refs.push({ id: `${c.id}:stripe-total`, amountCents: gap.succeededGapCents, kind: "payment_reversal", status: "succeeded", attemptId: c.id, externalPaymentId: null, reason: "", observed: true, ...(testAttempts.has(c.id) ? { test: true } : {}), at, platformFeeReturnedCents: null });
      if (gap.pendingGapCents > 0) refs.push({ id: `${c.id}:stripe-pending`, amountCents: gap.pendingGapCents, kind: "payment_reversal", status: "pending_stripe", attemptId: c.id, externalPaymentId: null, reason: "", ...(testAttempts.has(c.id) ? { test: true } : {}), at, platformFeeReturnedCents: null });
    }
    const pos = (Array.isArray(position.data) ? position.data[0] : position.data) as Record<string, unknown> | null | undefined;
    if (bill?.id !== pos?.bill_id || bill?.currency !== pos?.currency) return { ok: false };
    const reviews: LedgerReview[] = [];
    for (const r of (openReviews.data ?? []) as Record<string, unknown>[]) {
      if (typeof r.id !== "string" || num(r.amount_cents) === null) return { ok: false };
      reviews.push({ id: r.id, amountCents: r.amount_cents as number, settled: r.stripe_refund_status === "succeeded" });
    }
    const cds: LedgerCard[] = [];
    for (const r of (cards.data ?? []) as Record<string, unknown>[]) {
      if (typeof r.id !== "string" || num(r.amount_cents) === null) return { ok: false };
      cds.push({ kind: "card", id: r.id, amountCents: r.amount_cents as number, status: String(r.status), at: String(r.created_at), platformFeeCents: null, receiptSent: typeof r.receipt_sent_at === "string", ...(r.stripe_livemode !== true ? { test: true } : {}) });
    }
    if (liveProbe === null || earlier === null) return { ok: false };
    const ledger: VisitLedger = {
      studioLive: liveProbe, cardAssumesLive: inferStripeLivemode(), bill, cards: cds, externals: ext, refunds: refs, reviewOpen: pos?.review_open === true, reviews, earlier,
    };
    if (!pos || matchesVisitPosition(ledger, pos)) return { ok: true, ledger };

    // Constraint: before 0478 the database counted only settled price reductions in the balance.
    const legacy = { ...ledger, includePendingPriceReductions: false };
    return matchesVisitPosition(legacy, pos) ? { ok: true, ledger: legacy } : { ok: false };
  } catch {
    return { ok: false };
  }
}

export type CommandRow = { result: string; id: string | null; state: string | null };

export type CommandName = "ensure_visit_bill" | "record_visit_external_payment" | "confirm_visit_external_payment" | "void_visit_external_payment" | "request_payment_refund" | "cancel_split_card_attempt" | "resolve_payment_refund_review" | "mark_payment_refund_reviewed";

export async function callCommand(fn: CommandName, args: Record<string, unknown>): Promise<CommandRow> {
  try {
    const supabase = await createClient();
    const { data, error } =
      fn === "ensure_visit_bill" ? await supabase.rpc("ensure_visit_bill", args)
      : fn === "record_visit_external_payment" ? await supabase.rpc("record_visit_external_payment", args)
      : fn === "confirm_visit_external_payment" ? await supabase.rpc("confirm_visit_external_payment", args)
      : fn === "void_visit_external_payment" ? await supabase.rpc("void_visit_external_payment", args)
      : fn === "cancel_split_card_attempt" ? await supabase.rpc("cancel_split_card_attempt", args)
      : fn === "resolve_payment_refund_review" ? await supabase.rpc("resolve_payment_refund_review", args)
      : fn === "mark_payment_refund_reviewed" ? await supabase.rpc("mark_payment_refund_reviewed", args)
      : await supabase.rpc("request_payment_refund", args);
    if (error) return { result: "unavailable", id: null, state: null };
    const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null;
    if (!row || typeof row.result !== "string") return { result: "unavailable", id: null, state: null };
    const id = [row.payment_id, row.refund_id, row.attempt_id, row.bill_id].find((v) => typeof v === "string") as string | undefined;
    return { result: row.result, id: id ?? null, state: typeof row.state === "string" ? row.state : typeof row.status === "string" ? row.status : null };
  } catch {
    return { result: "unavailable", id: null, state: null };
  }
}

export async function readRefundRow(studioId: string, refundId: string): Promise<import("@/lib/billing/payment-partial-refund").PendingRefundRow | null> {
  try {
    const { data, error } = await (await createClient()).from("payment_refunds")
      .select("id, studio_id, attempt_id, amount_cents, status, source, requested_at, stripe_refund_id").eq("id", refundId).eq("studio_id", studioId).maybeSingle();
    if (error || !data || typeof data.attempt_id !== "string") return null;
    return { id: data.id as string, studioId: data.studio_id as string, attemptId: data.attempt_id, amountCents: data.amount_cents as number, status: String(data.status), requestedAt: String(data.requested_at ?? ""), source: String(data.source), stripeRefundId: typeof data.stripe_refund_id === "string" ? data.stripe_refund_id : null };
  } catch {
    return null;
  }
}
