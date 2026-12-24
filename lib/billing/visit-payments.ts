import "server-only";
import { isPreparedChargeExpired, isRecordedExpiry } from "@/lib/billing/prepared-charge-expiry-rule";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { createClient } from "@/lib/supabase/server";
import { readStudioLive } from "@/lib/billing/studio-live";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { aggregateRefundGaps, keepsRefundForBilledVisit, splitMoneyFound } from "@/lib/billing/visit-payments-core";
import { readBalancePreview } from "@/lib/billing/balance-preview";
import { readOpeningPayments } from "@/lib/billing/opening-payment";
import { readRefundFailureReviews } from "@/lib/billing/refund-failure-reviews";
import type { BillTax } from "@/lib/billing/tax/refund-breakdown";
import type {
  EarlierCardPayment, ExternalMethod, LedgerBill, LedgerCard, LedgerExternal, CorrectedRecord, LedgerRefund, LedgerReview, VisitCurrency, VisitLedger,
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

async function readBillTax(
  supabase: Awaited<ReturnType<typeof createClient>>, studioId: string, appointmentId: string, liveTotalCents: number, liveTaxCents: number | null,
): Promise<BillTax | null> {
  if (liveTaxCents === null) return null;
  const sale = await supabase.from("visit_bills").select("id, total_cents, tax_cents")
    .eq("studio_id", studioId).eq("appointment_id", appointmentId).is("supersedes_id", null).maybeSingle();
  const row = sale.data as Record<string, unknown> | null;
  if (sale.error || !row || typeof row.id !== "string" || num(row.total_cents) === null || num(row.tax_cents) === null) return null;
  const lines = await supabase.from("sale_tax_lines").select("label").eq("studio_id", studioId).eq("sale_kind", "visit_bill").eq("sale_id", row.id);
  if (lines.error) return null;
  const labels = ((lines.data ?? []) as Record<string, unknown>[]).map((l) => (typeof l.label === "string" ? l.label : null));
  return {
    saleTotalCents: row.total_cents as number, saleTaxCents: row.tax_cents as number, liveTotalCents, liveTaxCents,
    label: labels.length === 1 ? labels[0] : null,
  };
}

async function readCorrectedOpenings(supabase: Awaited<ReturnType<typeof createClient>>, studioId: string, appointmentId: string): Promise<CorrectedRecord[] | null> {
  const old = await supabase.from("appointment_settlements").select("id, method, amount_cents, recorded_at, superseded_by_settlement_id")
    .eq("studio_id", studioId).eq("appointment_id", appointmentId).not("superseded_at", "is", null).order("recorded_at");
  if (old.error) return null;
  const rows = ((old.data ?? []) as Record<string, unknown>[]).filter((r) => String(r.method).startsWith("paid_") && num(r.amount_cents) !== null && (r.amount_cents as number) > 0);
  if (rows.length === 0) return [];
  const next = await supabase.from("appointment_settlements").select("id, supersede_reason").eq("studio_id", studioId).in("id", rows.map((r) => String(r.superseded_by_settlement_id)));
  if (next.error) return null;
  const why = new Map(((next.data ?? []) as Record<string, unknown>[]).map((r) => [String(r.id), String(r.supersede_reason ?? "")]));
  return rows.map((r) => ({ id: String(r.id), method: r.method as ExternalMethod, amountCents: r.amount_cents as number, at: String(r.recorded_at), reason: why.get(String(r.superseded_by_settlement_id)) ?? "" }));
}

async function readFirstOpening(supabase: Awaited<ReturnType<typeof createClient>>, studioId: string, appointmentId: string) {
  const first = await supabase.from("visit_bills").select("opening_settlement_id").eq("studio_id", studioId).eq("appointment_id", appointmentId).is("supersedes_id", null).maybeSingle();
  const id = (first.data as Record<string, unknown> | null)?.opening_settlement_id;
  if (first.error || typeof id !== "string") return null;
  const read = await readOpeningPayments(supabase, studioId, [id]);
  return read.ok ? (read.byId.get(id) ?? null) : null;
}

export async function loadVisitLedger(studioId: string, appointmentId: string): Promise<LedgerLoad> {
  try {
    const supabase = await createClient();
    const [bills, externals, refunds, cards, position, openReviews, liveProbe, earlier] = await Promise.all([
      supabase.from("visit_bills").select("id, total_cents, currency, reference_fee_cents, fee_adjustment_reason, created_at, tax_settings_id, tax_cents, opening_settlement_id")
        .eq("studio_id", studioId).eq("appointment_id", appointmentId).is("superseded_at", null).maybeSingle(),
      supabase.from("visit_external_payments").select("id, method, amount_cents, state, recorded_at, note, confirmed_at, void_reason")
        .eq("studio_id", studioId).eq("appointment_id", appointmentId).order("recorded_at"),
      supabase.from("payment_refunds").select("id, amount_cents, kind, status, attempt_id, external_payment_id, requested_at, platform_fee_returned_cents, legacy, source")
        .eq("studio_id", studioId).eq("appointment_id", appointmentId).order("requested_at"),
      createAdminClient().from("payment_charge_attempts").select("id, amount_cents, status, created_at, cancelled_reason, receipt_sent_at, refund_status, refund_amount_cents, stripe_livemode")
        .eq("studio_id", studioId).eq("appointment_id", appointmentId).eq("charge_reason", "session_payment").not("visit_bill_id", "is", null).order("created_at"),
      supabase.rpc("get_visit_payment_position", { p_studio_id: studioId, p_appointment_id: appointmentId }),
      supabase.from("payment_refund_reviews").select("id, amount_cents, stripe_refund_status")
        .eq("studio_id", studioId).eq("appointment_id", appointmentId).is("resolved_at", null).order("opened_at"),
      readStudioLive(createAdminClient(), studioId),
      loadEarlierCardPayments(studioId, appointmentId),
    ]);
    if (bills.error || externals.error || refunds.error || cards.error || position.error || openReviews.error) return { ok: false };
    const anyFailed = ((refunds.data ?? []) as Record<string, unknown>[]).some((r) => r.status === "failed");
    const marks = await readRefundFailureReviews(supabase, studioId, anyFailed ? [appointmentId] : []);
    if (!marks.ok) return { ok: false };

    let bill: LedgerBill | null = null;
    if (bills.data) {
      const b = bills.data as Record<string, unknown>;
      const c = ccy(b.currency);
      if (typeof b.id !== "string" || num(b.total_cents) === null || !c) return { ok: false };
      bill = {
        id: b.id, totalCents: b.total_cents as number, currency: c, createdAt: String(b.created_at),
        referenceFeeCents: num(b.reference_fee_cents), feeAdjustmentReason: typeof b.fee_adjustment_reason === "string" ? b.fee_adjustment_reason : null,
      };
      if (typeof b.tax_settings_id === "string") {
        const tax = await readBillTax(supabase, studioId, appointmentId, bill.totalCents, num(b.tax_cents));
        if (!tax) return { ok: false };
        bill.tax = tax;
      }
      if (typeof b.opening_settlement_id === "string") {
        const read = await readOpeningPayments(supabase, studioId, [b.opening_settlement_id]);
        const opening = read.ok ? read.byId.get(b.opening_settlement_id) : undefined;
        if (!opening) return { ok: false };
        const corrected = await readCorrectedOpenings(supabase, studioId, appointmentId);
        if (!corrected) return { ok: false };
        bill.opening = { id: opening.id, method: opening.method, amountCents: opening.amountCents, at: opening.recordedAt, taxCents: opening.tax?.taxCents ?? 0, ...(corrected.length > 0 ? { corrected } : {}) };
        // Constraint: a corrected first payment moves the balance, so the first bill version is read as if it had been right (0622).
        const first = bill.tax ? await readFirstOpening(supabase, studioId, appointmentId) : null;
        if (bill.tax && first && first.id !== opening.id) {
          bill.tax = {
            ...bill.tax,
            saleTotalCents: bill.tax.saleTotalCents + first.amountCents - opening.amountCents,
            saleTaxCents: bill.tax.saleTaxCents + (first.tax?.taxCents ?? 0) - (opening.tax?.taxCents ?? 0),
          };
        } else if (bill.tax && !first) return { ok: false };
      }
    } else if (earlier !== null) {
      const preview = await readBalancePreview(studioId, appointmentId, earlier);
      if (!preview.ok) return { ok: false };
      bill = preview.bill;
    }
    const ext: LedgerExternal[] = [];
    for (const r of (externals.data ?? []) as Record<string, unknown>[]) {
      if (typeof r.id !== "string" || num(r.amount_cents) === null) return { ok: false };
      ext.push({
        kind: "external", id: r.id, method: r.method as ExternalMethod, amountCents: r.amount_cents as number,
        state: r.state as LedgerExternal["state"], at: String(r.recorded_at), note: typeof r.note === "string" ? r.note : null,
        ...(r.state === "voided" && typeof r.confirmed_at === "string" ? { correctedReason: String(r.void_reason ?? "") } : {}),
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
    if (bill && !bill.unsaved) {
      const returned = refs.filter((r) => r.status === "succeeded").reduce((a, r) => a + r.amountCents, 0);
      if (!pos || num(pos.refunded_cents) !== returned) return { ok: false };
    }
    const reviews: LedgerReview[] = [];
    for (const r of (openReviews.data ?? []) as Record<string, unknown>[]) {
      if (typeof r.id !== "string" || num(r.amount_cents) === null) return { ok: false };
      reviews.push({ id: r.id, amountCents: r.amount_cents as number, settled: r.stripe_refund_status === "succeeded" });
    }
    const cds: LedgerCard[] = [];
    for (const r of (cards.data ?? []) as Record<string, unknown>[]) {
      if (typeof r.id !== "string" || num(r.amount_cents) === null) return { ok: false };
      cds.push({ kind: "card", id: r.id, amountCents: r.amount_cents as number, status: String(r.status), at: String(r.created_at), platformFeeCents: null, receiptSent: typeof r.receipt_sent_at === "string", ...(r.stripe_livemode !== true ? { test: true } : {}),
        ...(splitCardExpired(r) ? { expired: true } : {}) });
    }
    if (liveProbe === null || earlier === null) return { ok: false };
    return { ok: true, ledger: {
      studioLive: liveProbe, cardAssumesLive: inferStripeLivemode(), bill, cards: cds, externals: ext, refunds: refs, reviewOpen: pos?.review_open === true, reviews, earlier } };
  } catch {
    return { ok: false };
  }
}

export type CommandRow = { result: string; id: string | null; state: string | null; source?: string };

export type CommandName = "ensure_visit_bill" | "ensure_visit_balance_bill" | "record_visit_external_payment" | "confirm_visit_external_payment" | "void_visit_external_payment" | "request_payment_refund" | "cancel_split_card_attempt" | "resolve_payment_refund_review" | "mark_payment_refund_reviewed" | "correct_visit_payment";

export async function callCommand(fn: CommandName, args: Record<string, unknown>): Promise<CommandRow> {
  try {
    const supabase = await createClient();
    const { data, error } =
      fn === "ensure_visit_bill" ? await supabase.rpc("ensure_visit_bill", args)
      : fn === "ensure_visit_balance_bill" ? await supabase.rpc("ensure_visit_balance_bill", args)
      : fn === "record_visit_external_payment" ? await supabase.rpc("record_visit_external_payment", args)
      : fn === "confirm_visit_external_payment" ? await supabase.rpc("confirm_visit_external_payment", args)
      : fn === "void_visit_external_payment" ? await supabase.rpc("void_visit_external_payment", args)
      : fn === "cancel_split_card_attempt" ? await supabase.rpc("cancel_split_card_attempt", args)
      : fn === "resolve_payment_refund_review" ? await supabase.rpc("resolve_payment_refund_review", args)
      : fn === "correct_visit_payment" ? await supabase.rpc("correct_visit_payment", args)
      : fn === "mark_payment_refund_reviewed" ? await supabase.rpc("mark_payment_refund_reviewed", args)
      : await supabase.rpc("request_payment_refund", args);
    if (error) return { result: "unavailable", id: null, state: null };
    const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null;
    if (!row || typeof row.result !== "string") return { result: "unavailable", id: null, state: null };
    const id = [row.payment_id, row.refund_id, row.attempt_id, row.bill_id].find((v) => typeof v === "string") as string | undefined;
    return { result: row.result, id: id ?? null, state: typeof row.state === "string" ? row.state : typeof row.status === "string" ? row.status : null, ...(typeof row.source === "string" ? { source: row.source } : {}) };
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

function splitCardExpired(r: Record<string, unknown>): boolean {
  const status = String(r.status);
  const createdAt = typeof r.created_at === "string" ? r.created_at : null;
  const cancelledReason = typeof r.cancelled_reason === "string" ? r.cancelled_reason : null;
  return isPreparedChargeExpired({ status, created_at: createdAt }) || isRecordedExpiry({ status, cancelled_reason: cancelledReason });
}
