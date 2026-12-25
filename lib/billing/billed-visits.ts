import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readInChunks } from "@/lib/dashboard/in-chunks";
import { readRefundFailureReviews } from "@/lib/billing/refund-failure-reviews";
import { readRecordedTaxLines, recordedBillTax, type RecordedTaxLines } from "@/lib/billing/tax/recorded-sale-tax";
import { readOpeningPayments, visitTaxWithOpening } from "@/lib/billing/opening-payment";
import { aggregateRefundGaps, billedOutstanding, keepsRefundForBilledVisit, type BilledOutstanding, type BilledVisitRows } from "@/lib/billing/visit-payments-core";

// Constraint: tax lines belong to a bill's first version; a price reduction writes later versions without lines.
export async function readBillTaxLines(supabase: SupabaseClient, studioId: string, appointmentIds: readonly string[]): Promise<RecordedTaxLines> {
  if (appointmentIds.length === 0) return { ok: true, bySale: new Map() };
  const first = await readInChunks<{ id: string; appointment_id: string }>(appointmentIds, (chunk) =>
    supabase.from("visit_bills").select("id, appointment_id").eq("studio_id", studioId).is("supersedes_id", null).in("appointment_id", chunk),
  );
  if (!first.ok) return { ok: false };
  const lines = await readRecordedTaxLines(supabase, studioId, "visit_bill", first.rows.map((b) => b.id));
  if (!lines.ok) return { ok: false };
  return { ok: true, bySale: new Map(first.rows.map((b) => [b.appointment_id, lines.bySale.get(b.id) ?? []])) };
}

export async function readBilledVisits(
  supabase: SupabaseClient,
  studioId: string,
  appointmentIds: readonly string[],
): Promise<{ ok: true; billed: Map<string, BilledVisitRows> } | { ok: false }> {
  const billed = new Map<string, BilledVisitRows>();
  if (appointmentIds.length === 0) return { ok: true, billed };
  const bills = await readInChunks<{ appointment_id: string; total_cents: number; currency: string; tax_settings_id?: string | null; subtotal_cents?: number | null; tax_cents?: number | null; opening_settlement_id?: string | null }>(appointmentIds, (chunk) =>
    supabase.from("visit_bills").select("appointment_id, total_cents, currency, tax_settings_id, subtotal_cents, tax_cents, opening_settlement_id").eq("studio_id", studioId).is("superseded_at", null).in("appointment_id", chunk),
  );
  if (!bills.ok) return { ok: false };
  if (bills.rows.length === 0) return { ok: true, billed };
  const ids = bills.rows.map((b) => b.appointment_id);
  const [ext, refs, attempts, reviews] = await Promise.all([
    readInChunks<{ appointment_id: string; amount_cents: number; state: string }>(ids, (chunk) =>
      supabase.from("visit_external_payments").select("appointment_id, amount_cents, state").eq("studio_id", studioId).in("appointment_id", chunk)),
    readInChunks<{ id: string; appointment_id: string; attempt_id: string | null; external_payment_id?: string | null; amount_cents: number; status: string; legacy: boolean; kind: string }>(ids, (chunk) =>
      supabase.from("payment_refunds").select("id, appointment_id, attempt_id, external_payment_id, amount_cents, status, legacy, kind").order("requested_at").eq("studio_id", studioId).in("appointment_id", chunk)),
    readInChunks<{ id: string; appointment_id: string; status: string | null; amount_cents: number | null; refund_status: string | null; refund_amount_cents: number | null; stripe_livemode: boolean | null; currency: string | null }>(ids, (chunk) =>
      supabase.from("payment_charge_attempts").select("id, appointment_id, status, amount_cents, currency, refund_status, refund_amount_cents, stripe_livemode").eq("studio_id", studioId).eq("charge_reason", "session_payment").not("visit_bill_id", "is", null).in("appointment_id", chunk)),
    readInChunks<{ appointment_id: string | null; amount_cents: number }>(ids, (chunk) =>
      supabase.from("payment_refund_reviews").select("appointment_id, amount_cents").eq("studio_id", studioId).is("resolved_at", null).in("appointment_id", chunk)),
  ]);
  if (!ext.ok || !refs.ok || !attempts.ok || !reviews.ok) return { ok: false };
  const marks = await readRefundFailureReviews(supabase, studioId, [...new Set(refs.rows.filter((r) => r.status === "failed").map((r) => r.appointment_id))]);
  if (!marks.ok) return { ok: false };
  const billTax = await readBillTaxLines(supabase, studioId, bills.rows.filter((b) => b.tax_settings_id != null).map((b) => b.appointment_id));
  const openings = await readOpeningPayments(supabase, studioId, bills.rows.flatMap((b) => b.opening_settlement_id ?? []));
  if (!openings.ok) return { ok: false };
  const testAttempts = new Set(attempts.rows.filter((a) => a.stripe_livemode !== true).map((a) => a.id));
  const billedAttempts = new Set(attempts.rows.map((a) => a.id));
  for (const b of bills.rows) {
    const opening = b.opening_settlement_id ? openings.byId.get(b.opening_settlement_id) : undefined;
    const tax = b.tax_settings_id != null ? recordedBillTax(b, billTax.ok ? (billTax.bySale.get(b.appointment_id) ?? []) : []) : undefined;
    billed.set(b.appointment_id, {
      totalCents: b.total_cents,
      ...(tax !== undefined ? { tax: opening ? visitTaxWithOpening(opening, tax) : tax } : {}),
      ...(opening ? { openingCents: opening.amountCents } : {}),
      currency: b.currency,
      reviewOpen: reviews.rows.some((r) => r.appointment_id === b.appointment_id),
      cards: attempts.rows.filter((a) => a.appointment_id === b.appointment_id && a.stripe_livemode === true).map((a) => ({ status: a.status, amountCents: a.amount_cents, currency: a.currency })),
      externals: ext.rows.filter((r) => r.appointment_id === b.appointment_id).map((r) => ({ amountCents: r.amount_cents, state: r.state })),
      refunds: [
        ...refs.rows.filter((r) => r.appointment_id === b.appointment_id && keepsRefundForBilledVisit({ legacy: r.legacy, attemptId: r.attempt_id }, billedAttempts)).map((r) => ({ amountCents: r.amount_cents, status: r.status, kind: r.kind, attemptId: r.attempt_id, ...(r.external_payment_id ? { externalPaymentId: r.external_payment_id } : {}), ...(r.attempt_id && testAttempts.has(r.attempt_id) ? { uncounted: true } : {}), ...(marks.byRefund.has(r.id) ? { reviewed: marks.byRefund.get(r.id) } : {}) })),
        ...attempts.rows.filter((a) => a.appointment_id === b.appointment_id && a.status === "succeeded" && typeof a.amount_cents === "number").flatMap((a) => {
          const mine = refs.rows.filter((r) => r.attempt_id === a.id);
          const gap = aggregateRefundGaps({ id: a.id, amountCents: a.amount_cents as number, refundStatus: a.refund_status, refundAmountCents: a.refund_amount_cents },
            mine.filter((r) => r.status === "succeeded").reduce((n, r) => n + r.amount_cents, 0), mine.filter((r) => r.status === "pending_stripe").reduce((n, r) => n + r.amount_cents, 0));
          return [
            ...(gap.succeededGapCents > 0 ? [{ amountCents: gap.succeededGapCents, status: "succeeded", attemptId: a.id }] : []),
            ...(gap.pendingGapCents > 0 ? [{ amountCents: gap.pendingGapCents, status: "pending_stripe", attemptId: a.id }] : []),
          ];
        }),
        ...reviews.rows.filter((r) => r.appointment_id === b.appointment_id).map((r) => ({ amountCents: r.amount_cents, status: "pending_stripe" })),
      ],
    });
  }
  return { ok: true, billed };
}

export function billedPaymentState(
  bill: BilledVisitRows,
  cards: ReadonlyArray<{ status: string | null; amount_cents?: number | null; currency?: string | null }>,
): "paid" | "chargeable" | "unavailable" {
  const r: BilledOutstanding = billedOutstanding(bill, cards.map((c) => ({ status: c.status, amountCents: c.amount_cents ?? null, currency: c.currency ?? null })));
  return r.kind === "paid" ? "paid" : r.kind === "owed" ? "chargeable" : "unavailable";
}
