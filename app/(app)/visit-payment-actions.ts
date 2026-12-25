"use server";

import { expireStalePreparedCharges } from "@/lib/billing/prepared-charge-expiry";
import { revalidatePath } from "next/cache";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { insuredBillRefusal, insuredCorrectionRefusal } from "@/lib/insurance/prepared-charge";
import type { VisitInsurance } from "@/lib/insurance/visit-insurance";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { CARD_PAYMENT_MINIMUM_CENTS } from "@/lib/billing/session-payment-types";
import { resolveAppointmentQuotedAmountCents } from "@/lib/billing/appointment-settlement";
import { freezeReceiptOnceRecorded } from "@/lib/billing/freeze-receipt";
import { callCommand, loadVisitLedger, readRefundRow, readSplitPaymentsSwitch, splitPaymentsEnabled, submissionRecorded, visitCopay } from "@/lib/billing/visit-payments";
import {
  commandNote, parseDollarsToCents, visitBalance, type CommandNote, type ExternalMethod, type VisitBalance, type VisitLedger,
} from "@/lib/billing/visit-payments-core";

export type SplitState = { ledger: VisitLedger; balance: VisitBalance | null };
export type SplitActionResult = { ok: boolean; code: string; note: CommandNote; state: SplitState | null; id?: string | null };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const METHODS: readonly ExternalMethod[] = ["paid_cash", "paid_e_transfer", "paid_other_external"];
const str = (v: FormDataEntryValue | null) => (typeof v === "string" ? v.trim() : "");

async function owner() {
  try {
    const { practitioner, studio } = await getCurrentPractitionerWithStudio();
    if (practitioner.role !== "owner") return null;
    return { studioId: studio.id, timezone: studio.timezone, isOwner: practitioner.role === "owner" };
  } catch {
    return null;
  }
}

async function finish(studioId: string, appointmentId: string, code: string, id: string | null = null): Promise<SplitActionResult> {
  const load = await loadVisitLedger(studioId, appointmentId);
  const state = load.ok ? { ledger: load.ledger, balance: visitBalance(load.ledger) } : null;
  const note = commandNote(code, { collectableCents: state?.balance?.collectableCents, currency: state?.ledger.bill?.currency ?? null });
  revalidatePath("/dashboard");
  return { ok: note.tone !== "blocked", code, note, state, id };
}

const refuse = (code: string): SplitActionResult => ({ ok: false, code, note: commandNote(code), state: null });

export async function getSplitStateAction(appointmentId: string): Promise<{ enabled: boolean; state: SplitState | null; insurance?: VisitInsurance }> {
  const who = await owner();
  if (!who || !UUID.test(appointmentId)) return { enabled: false, state: null };
  const [enabled, insurance] = await Promise.all([splitPaymentsEnabled(who.studioId, appointmentId), visitCopay(who.studioId, appointmentId)]);
  const load = await loadVisitLedger(who.studioId, appointmentId);
  const state = load.ok ? { ledger: load.ledger, balance: visitBalance(load.ledger) } : null;
  if (!enabled && !state?.ledger.bill) return { enabled: false, state: null, ...(insurance ? { insurance } : {}) };
  return { enabled, state, insurance };
}

// Constraint: a payment sends the balance its screen showed, so an outdated second device takes nothing.
function shownBalance(payingCents: number, formData: FormData): { cents: number | null } | { refused: string } {
  const seen = str(formData.get("balance_cents"));
  if (seen === "") return { cents: null };
  if (!/^\d{1,8}$/.test(seen)) return { refused: "invalid_input" };
  return payingCents > Number(seen) ? { refused: "exceeds_balance" } : { cents: Number(seen) };
}

export async function startSplitBillAction(formData: FormData): Promise<SplitActionResult> {
  const who = await owner();
  if (!who) return refuse("not_owner");
  const appointmentId = str(formData.get("appointment_id"));
  if (!UUID.test(appointmentId)) return refuse("invalid_input");
  const seen = /^\d{1,8}$/.test(str(formData.get("reference_fee_cents"))) ? Number(str(formData.get("reference_fee_cents"))) : 0;
  if (seen <= 0) return refuse("invalid_input");
  if ((await resolveAppointmentQuotedAmountCents(who.studioId, appointmentId, who.timezone, who.isOwner)) !== seen) return refuse("fee_changed");
  const finalRaw = str(formData.get("final_amount_dollars"));
  let finalCents: number | null = null;
  if (finalRaw !== "") {
    finalCents = finalRaw === "0" || finalRaw === "0.00" ? 0 : parseDollarsToCents(finalRaw);
    if (finalCents === null) return refuse("invalid_input");
  }
  const row = await callCommand("ensure_visit_bill", {
    p_studio_id: who.studioId, p_appointment_id: appointmentId, p_final_cents: finalCents,
    p_fee_adjustment_reason: str(formData.get("adjustment_reason")) || null, p_livemode: inferStripeLivemode(),
  });
  return finish(who.studioId, appointmentId, row.result, row.id);
}

export async function recordExternalPaymentAction(formData: FormData): Promise<SplitActionResult> {
  const who = await owner();
  if (!who) return refuse("not_owner");
  const appointmentId = str(formData.get("appointment_id"));
  const method = str(formData.get("method")) as ExternalMethod;
  const submissionId = str(formData.get("submission_id"));
  const cents = parseDollarsToCents(str(formData.get("amount_dollars")));
  if (!UUID.test(appointmentId) || !UUID.test(submissionId) || !METHODS.includes(method) || cents === null) return refuse("invalid_input");
  const insurance = await visitCopay(who.studioId, appointmentId);
  if (insurance) {
    const load = await loadVisitLedger(who.studioId, appointmentId);
    const refused = load.ok ? await insuredBillRefusal(who.studioId, appointmentId, insurance, cents, load.ledger) : "insurance_unreadable";
    // Constraint: a repeat of a payment that was recorded before still gets its own answer, not a refusal.
    if (refused && !(await submissionRecorded(who.studioId, submissionId))) return refuse(refused);
  }
  await expireStalePreparedCharges(createAdminClient(), { studioId: who.studioId, appointmentId, chargeReason: "session_payment" });
  const shown = shownBalance(cents, formData);
  if ("refused" in shown) return finish(who.studioId, appointmentId, shown.refused);
  const payment = {
    p_studio_id: who.studioId, p_appointment_id: appointmentId, p_method: method, p_amount_cents: cents,
    p_submission_id: submissionId, p_note: str(formData.get("note")) || null,
  };
  const row = shown.cents === null
    ? await callCommand("record_visit_external_payment", payment)
    : await callCommand("record_balance_payment", { ...payment, p_expected_cents: shown.cents, p_livemode: inferStripeLivemode() });
  if (row.result === "recorded" && method === "paid_cash" && row.id) freezeReceiptOnceRecorded(who.studioId, { source: "visit_external_payment", id: row.id });
  return finish(who.studioId, appointmentId, row.result, row.id);
}

// Constraint: zero means the payment never happened; a card payment is refunded, never corrected.
export async function correctPaymentAction(formData: FormData): Promise<SplitActionResult> {
  const who = await owner();
  if (!who) return refuse("not_owner");
  const appointmentId = str(formData.get("appointment_id"));
  const paymentId = str(formData.get("payment_id"));
  const method = str(formData.get("method")) as ExternalMethod;
  const submissionId = str(formData.get("submission_id"));
  const reason = str(formData.get("reason"));
  const never = str(formData.get("never_happened")) === "true";
  const cents = never ? 0 : parseDollarsToCents(str(formData.get("amount_dollars")));
  if (!UUID.test(appointmentId) || !UUID.test(paymentId) || !UUID.test(submissionId) || !METHODS.includes(method) || cents === null || reason === "" || reason.length > 500) return refuse("invalid_input");
  const insurance = await visitCopay(who.studioId, appointmentId);
  if (insurance) {
    const load = await loadVisitLedger(who.studioId, appointmentId);
    const refused = load.ok ? await insuredCorrectionRefusal(who.studioId, appointmentId, insurance, paymentId, cents, load.ledger) : "insurance_unreadable";
    if (refused) return finish(who.studioId, appointmentId, refused);
  }
  await expireStalePreparedCharges(createAdminClient(), { studioId: who.studioId, appointmentId, chargeReason: "session_payment" });
  const row = await callCommand("correct_visit_payment", {
    p_studio_id: who.studioId, p_appointment_id: appointmentId, p_payment_id: paymentId, p_method: method, p_amount_cents: cents, p_reason: reason, p_submission_id: submissionId,
  });
  if (row.result === "corrected" && row.id && cents > 0) freezeReceiptOnceRecorded(who.studioId, { source: row.source === "settlement" ? "settlement" : "visit_external_payment", id: row.id });
  return finish(who.studioId, appointmentId, row.result, row.id);
}

export async function confirmTransferAction(formData: FormData): Promise<SplitActionResult> {
  const who = await owner();
  if (!who) return refuse("not_owner");
  const appointmentId = str(formData.get("appointment_id"));
  const paymentId = str(formData.get("payment_id"));
  if (!UUID.test(appointmentId) || !UUID.test(paymentId)) return refuse("invalid_input");
  const row = await callCommand("confirm_visit_external_payment", { p_studio_id: who.studioId, p_payment_id: paymentId });
  if (row.result === "confirmed") freezeReceiptOnceRecorded(who.studioId, { source: "visit_external_payment", id: paymentId });
  return finish(who.studioId, appointmentId, row.result, row.id);
}

export async function cancelSplitCardAttemptAction(formData: FormData): Promise<SplitActionResult> {
  const who = await owner();
  if (!who) return refuse("not_owner");
  const appointmentId = str(formData.get("appointment_id"));
  const attemptId = str(formData.get("attempt_id"));
  if (!UUID.test(appointmentId) || !UUID.test(attemptId)) return refuse("invalid_input");
  const row = await callCommand("cancel_split_card_attempt", { p_studio_id: who.studioId, p_attempt_id: attemptId, p_reason: null });
  return finish(who.studioId, appointmentId, row.result, row.id);
}

export async function voidTransferAction(formData: FormData): Promise<SplitActionResult> {
  const who = await owner();
  if (!who) return refuse("not_owner");
  const appointmentId = str(formData.get("appointment_id"));
  const paymentId = str(formData.get("payment_id"));
  const reason = str(formData.get("reason"));
  if (!UUID.test(appointmentId) || !UUID.test(paymentId) || reason === "" || reason.length > 500) return refuse("invalid_input");
  const row = await callCommand("void_visit_external_payment", { p_studio_id: who.studioId, p_payment_id: paymentId, p_reason: reason });
  return finish(who.studioId, appointmentId, row.result, row.id);
}

export async function refundExternalPaymentAction(formData: FormData): Promise<SplitActionResult> {
  const who = await owner();
  if (!who) return refuse("not_owner");
  const appointmentId = str(formData.get("appointment_id"));
  const paymentId = str(formData.get("payment_id"));
  const kind = str(formData.get("kind"));
  const submissionId = str(formData.get("submission_id"));
  const cents = parseDollarsToCents(str(formData.get("amount_dollars")));
  const reason = str(formData.get("reason"));
  if (!UUID.test(appointmentId) || !UUID.test(paymentId) || !UUID.test(submissionId) || cents === null || reason === "" || reason.length > 500
      || (kind !== "price_reduction" && kind !== "payment_reversal")) return refuse("invalid_input");
  const row = await callCommand("request_payment_refund", {
    p_studio_id: who.studioId, p_appointment_id: appointmentId, p_attempt_id: null, p_external_payment_id: paymentId,
    p_amount_cents: cents, p_kind: kind, p_reason: reason, p_submission_id: submissionId,
  });
  if (row.id && (row.result === "recorded" || row.result === "requested" || row.result === "already_requested")) {
    const confirmed = await notifyClientOfExternalRefundSafely({ studioId: who.studioId, refundId: row.id });
    const out = await finish(who.studioId, appointmentId, row.result, row.id);
    if (confirmed) return out;
    return { ...out, note: { ...out.note, message: `${out.note.message} Hone couldn't confirm the refund email to the client, so please let them know.` } };
  }
  return finish(who.studioId, appointmentId, row.result, row.id);
}

import { createAdminClient } from "@/lib/supabase/admin-server";
import { getSessionPaymentEligibility } from "@/lib/billing/session-payment-eligibility";
import { parsePaymentCurrency } from "@/lib/billing/payment-jurisdiction";
import { executeSessionPaymentChargeAction } from "@/app/(app)/clients/[id]/sessions/[sessionId]/payment-actions";

export type SplitCardPrepareResult =
  | { ok: true; attemptId: string; currency: "cad" | "usd"; amountCents: number }
  | { ok: false; code: string; note: CommandNote; state: SplitState | null };

const CURRENCY_CHANGED = "The currency shown no longer matches the studio's verified currency. Reload the page, check the amount, and try again.";

async function splitFail(studioId: string, appointmentId: string, code: string, message?: string): Promise<SplitCardPrepareResult> {
  const f = await finish(studioId, appointmentId, code);
  return { ok: false, code, note: message ? { tone: "blocked", message } : f.note, state: f.state };
}

export async function prepareSplitCardPaymentAction(formData: FormData): Promise<SplitCardPrepareResult> {
  const who = await owner();
  if (!who) return { ok: false, code: "not_owner", note: commandNote("not_owner"), state: null };
  const { practitioner } = await getCurrentPractitionerWithStudio();
  const appointmentId = str(formData.get("appointment_id"));
  const submissionId = str(formData.get("submission_id"));
  const cents = parseDollarsToCents(str(formData.get("amount_dollars")));
  if (!UUID.test(appointmentId) || !UUID.test(submissionId) || cents === null) return splitFail(who.studioId, appointmentId, "invalid_input");
  if (cents < CARD_PAYMENT_MINIMUM_CENTS) return splitFail(who.studioId, appointmentId, "card_minimum");
  const load = await loadVisitLedger(who.studioId, appointmentId);
  if (!load.ok) return splitFail(who.studioId, appointmentId, "unavailable");
  if (!load.ledger.bill?.opening) {
    const splitSwitch = await readSplitPaymentsSwitch(who.studioId, appointmentId);
    if (splitSwitch !== "on") return splitFail(who.studioId, appointmentId, splitSwitch === "off" ? "split_payments_off" : "unavailable");
  }
  if (!load.ledger.bill || (load.ledger.bill.unsaved && str(formData.get("balance_cents")) === "")) return splitFail(who.studioId, appointmentId, "no_bill");

  const admin = createAdminClient();
  const prior = await admin.from("payment_charge_attempts").select("id, amount_cents, currency, appointment_id, status")
    .eq("studio_id", who.studioId).eq("submission_id", submissionId).maybeSingle();
  if (prior.data) {
    const c = parsePaymentCurrency(prior.data.currency);
    if (c && prior.data.amount_cents === cents && prior.data.appointment_id === appointmentId && ["ready", "pending_stripe", "succeeded"].includes(String(prior.data.status))) return { ok: true, attemptId: prior.data.id as string, currency: c, amountCents: cents };
    return splitFail(who.studioId, appointmentId, "submission_reused");
  }
  const refused = await insuredBillRefusal(who.studioId, appointmentId, await visitCopay(who.studioId, appointmentId), cents, load.ledger);
  if (refused) return splitFail(who.studioId, appointmentId, refused);

  const sess = await admin.from("sessions").select("id").eq("studio_id", who.studioId).eq("appointment_id", appointmentId).is("deleted_at", null)
    .order("created_at", { ascending: false }).order("id", { ascending: false }).limit(1).maybeSingle();
  if (sess.error || !sess.data) {
    return splitFail(who.studioId, appointmentId, "no_session", "Card payment needs a chart entry for this visit. Add one first, or record the payment as cash or a transfer.");
  }
  const sessionId = sess.data.id as string;
  await expireStalePreparedCharges(admin, { studioId: who.studioId, appointmentId, chargeReason: "session_payment" });
  const eligibility = await getSessionPaymentEligibility({ studioId: who.studioId, sessionId, allowActiveAttempt: true });
  if (!eligibility.eligible) {
    return splitFail(who.studioId, appointmentId, "not_eligible", eligibility.blockingReasons[0] ?? "This visit cannot take a card payment right now.");
  }
  if (parsePaymentCurrency(str(formData.get("expected_currency"))) !== eligibility.jurisdiction.currency) {
    return splitFail(who.studioId, appointmentId, "currency_changed", CURRENCY_CHANGED);
  }

  const shown = shownBalance(cents, formData);
  if ("refused" in shown) return splitFail(who.studioId, appointmentId, shown.refused);
  if (shown.cents !== null) {
    const bill = await callCommand("ensure_visit_balance_bill", {
      p_studio_id: who.studioId, p_appointment_id: appointmentId, p_expected_cents: shown.cents, p_livemode: inferStripeLivemode(), p_submission_id: submissionId,
    });
    if (bill.result !== "created" && bill.result !== "exists") return splitFail(who.studioId, appointmentId, bill.result);
  }
  const { data: inserted, error } = await admin.from("payment_charge_attempts").insert({
    studio_id: who.studioId, charge_reason: "session_payment", client_id: eligibility.client.id, appointment_id: appointmentId, session_id: sessionId,
    created_by_practitioner_id: practitioner.id, amount_cents: cents, currency: eligibility.jurisdiction.currency, status: "ready",
    client_payment_method_id: eligibility.card.id, card_authorization_signature_id: eligibility.cardAuthorization.signatureId,
    stripe_account_id: eligibility.stripeAccountId, stripe_customer_id: eligibility.stripeCustomerId, stripe_payment_method_id: eligibility.stripePaymentMethodId,
    stripe_livemode: inferStripeLivemode(), submission_id: submissionId, ...(shown.cents === null ? {} : { shown_balance_cents: shown.cents }),
  }).select("id").single();
  if (error) {
    if (error.code === "PY005") return splitFail(who.studioId, appointmentId, "balance_changed");
    if (error.code === "PY001" || error.code === "PY002") return splitFail(who.studioId, appointmentId, error.code);
    if (error.code === "23505") {
      const again = await admin.from("payment_charge_attempts").select("id, amount_cents, currency, appointment_id, status").eq("studio_id", who.studioId).eq("submission_id", submissionId).maybeSingle();
      const c = again.data ? parsePaymentCurrency(again.data.currency) : null;
      if (again.data && c && again.data.amount_cents === cents && again.data.appointment_id === appointmentId && ["ready", "pending_stripe", "succeeded"].includes(String(again.data.status))) return { ok: true, attemptId: again.data.id as string, currency: c, amountCents: cents };
    }
    return splitFail(who.studioId, appointmentId, "unavailable");
  }
  revalidatePath("/dashboard");
  return { ok: true, attemptId: inserted.id as string, currency: eligibility.jurisdiction.currency, amountCents: cents };
}

export type SplitCardStatus =
  | { outcome: "succeeded"; state: SplitState | null }
  | { outcome: "failed"; message: string; state: SplitState | null }
  | { outcome: "unknown"; state: SplitState | null };

export async function runSplitCardPaymentAction(formData: FormData): Promise<SplitCardStatus> {
  const who = await owner();
  const appointmentId = str(formData.get("appointment_id"));
  const attemptId = str(formData.get("attempt_id"));
  if (!who || !UUID.test(appointmentId) || !UUID.test(attemptId)) return { outcome: "unknown", state: null };
  const row = await createAdminClient().from("payment_charge_attempts").select("id, status, currency")
    .eq("id", attemptId).eq("studio_id", who.studioId).eq("appointment_id", appointmentId).not("visit_bill_id", "is", null).maybeSingle();
  const after = async () => {
    const l = await loadVisitLedger(who.studioId, appointmentId);
    return l.ok ? { ledger: l.ledger, balance: visitBalance(l.ledger) } : null;
  };
  if (row.error || !row.data) return { outcome: "unknown", state: await after() };
  if (row.data.status === "succeeded") return { outcome: "succeeded", state: await after() };
  if (row.data.status === "failed") return { outcome: "failed", message: "The card was not charged.", state: await after() };

  if (row.data.status !== "pending_stripe") {
    const splitSwitch = await readSplitPaymentsSwitch(who.studioId, appointmentId);
    if (splitSwitch !== "on") {
      const state = await after();
      if (!state?.ledger.bill?.opening) {
        // Constraint: nothing was sent yet, so checkout keeps asking instead of dropping a prepared charge.
        return splitSwitch === "off" ? { outcome: "failed", message: commandNote("split_payments_off").message, state } : { outcome: "unknown", state };
      }
    }
  }

  const f = new FormData();
  f.set("attempt_id", attemptId);
  f.set("confirm_charge", "true");
  f.set("expected_currency", String(row.data.currency));
  const result = await executeSessionPaymentChargeAction(f);
  revalidatePath("/dashboard");
  if (result.ok) return { outcome: "succeeded", state: await after() };
  if (result.outcome === "failed") return { outcome: "failed", message: result.error, state: await after() };
  if (row.data.status !== "pending_stripe" && (result.outcome === "blocked" || result.outcome === "authorization_not_current" || result.outcome === "lineage_mismatch" || result.outcome === "live_mode_blocked")) {
    return { outcome: "failed", message: result.error, state: await after() };
  }
  return { outcome: "unknown", state: await after() };
}

import { refundCardPaymentPartial } from "@/lib/billing/payment-partial-refund";
import { notifyClientOfExternalRefundSafely } from "@/lib/billing/refund-confirmation-email";

export type CardRefundResult = SplitActionResult & { checking?: boolean; refundId?: string | null };

export async function refundCardPaymentAction(formData: FormData): Promise<CardRefundResult> {
  const who = await owner();
  if (!who) return refuse("not_owner");
  const appointmentId = str(formData.get("appointment_id"));
  const attemptId = str(formData.get("attempt_id"));
  const kind = str(formData.get("kind"));
  const submissionId = str(formData.get("submission_id"));
  const cents = parseDollarsToCents(str(formData.get("amount_dollars")));
  const reason = str(formData.get("reason"));
  if (!UUID.test(appointmentId) || !UUID.test(attemptId) || !UUID.test(submissionId) || cents === null || reason === "" || reason.length > 500
      || (kind !== "price_reduction" && kind !== "payment_reversal")) return refuse("invalid_input");
  const seen = await loadVisitLedger(who.studioId, appointmentId);
  const payment = seen.ok ? seen.ledger.cards.find((c) => c.id === attemptId) : undefined;
  if (!payment) return refuse("unavailable");
  if ((payment.test !== true) !== inferStripeLivemode()) return refuse("payment_mode_mismatch");
  const row = await callCommand("request_payment_refund", {
    p_studio_id: who.studioId, p_appointment_id: appointmentId, p_attempt_id: attemptId, p_external_payment_id: null,
    p_amount_cents: cents, p_kind: kind, p_reason: reason, p_submission_id: submissionId,
  });
  if ((row.result !== "requested" && row.result !== "already_requested") || !row.id) return finish(who.studioId, appointmentId, row.result, row.id);

  const pending = await readRefundRow(who.studioId, row.id);
  if (!pending) return { ...(await finish(who.studioId, appointmentId, "unavailable", row.id)), ok: false, refundId: row.id, checking: true, note: { tone: "info", message: "Checking refund status" } };
  const sent = await refundCardPaymentPartial({ row: pending, feeReturnedCents: null });
  const out = await finish(who.studioId, appointmentId, sent.outcome === "failed" ? "refund_failed" : row.result, row.id);
  if (sent.outcome === "unknown") return { ...out, ok: true, checking: true, refundId: row.id, note: { tone: "info", message: "Checking refund status" } };
  if (sent.outcome === "failed" || sent.outcome === "blocked") return { ...out, ok: false, refundId: row.id, note: { tone: "blocked", message: sent.message } };
  return { ...out, refundId: row.id, note: { tone: "ok", message: sent.message } };
}

export async function recheckCardRefundAction(formData: FormData): Promise<CardRefundResult> {
  const who = await owner();
  if (!who) return refuse("not_owner");
  const appointmentId = str(formData.get("appointment_id"));
  const refundId = str(formData.get("refund_id"));
  if (!UUID.test(appointmentId) || !UUID.test(refundId)) return refuse("invalid_input");
  const loaded = await loadVisitLedger(who.studioId, appointmentId);
  const mine = loaded.ok ? loaded.ledger.refunds.find((r) => r.id === refundId) : null;
  if (!mine || !mine.attemptId) return refuse("not_found");
  if (mine.status !== "pending_stripe") return { ...(await finish(who.studioId, appointmentId, "already_requested", refundId)), refundId };
  const pending = await readRefundRow(who.studioId, refundId);
  if (!pending) return { ...(await finish(who.studioId, appointmentId, "unavailable", refundId)), ok: false, refundId, checking: true, note: { tone: "info", message: "Checking refund status" } };
  const sent = await refundCardPaymentPartial({ row: pending, feeReturnedCents: null });
  const out = await finish(who.studioId, appointmentId, sent.outcome === "failed" ? "refund_failed" : "requested", refundId);
  if (sent.outcome === "unknown") return { ...out, ok: true, checking: true, refundId, note: { tone: "info", message: "Checking refund status" } };
  if (sent.outcome === "failed" || sent.outcome === "blocked") return { ...out, ok: false, refundId, note: { tone: "blocked", message: sent.message } };
  return { ...out, refundId, note: { tone: "ok", message: sent.message } };
}

export async function resolveRefundReviewAction(formData: FormData): Promise<SplitActionResult> {
  const who = await owner();
  if (!who) return refuse("not_owner");
  const appointmentId = str(formData.get("appointment_id"));
  const reviewId = str(formData.get("review_id"));
  if (!UUID.test(appointmentId) || !UUID.test(reviewId)) return refuse("invalid_input");
  const row = await callCommand("resolve_payment_refund_review", { p_review_id: reviewId });
  return finish(who.studioId, appointmentId, row.result);
}

export async function markRefundReviewedAction(formData: FormData): Promise<SplitActionResult> {
  const who = await owner();
  if (!who) return refuse("not_owner");
  const appointmentId = str(formData.get("appointment_id"));
  const refundId = str(formData.get("refund_id"));
  if (!UUID.test(appointmentId) || !UUID.test(refundId)) return refuse("invalid_input");
  const row = await callCommand("mark_payment_refund_reviewed", { p_studio_id: who.studioId, p_refund_id: refundId });
  return finish(who.studioId, appointmentId, row.result);
}

import { sendPaymentChargeReceiptAction } from "@/app/(app)/clients/[id]/sessions/[sessionId]/payment-actions";

export async function sendSplitCardReceiptAction(formData: FormData): Promise<SplitActionResult> {
  const who = await owner();
  if (!who) return refuse("not_owner");
  const appointmentId = str(formData.get("appointment_id"));
  const attemptId = str(formData.get("attempt_id"));
  if (!UUID.test(appointmentId) || !UUID.test(attemptId)) return refuse("invalid_input");
  const own = await createAdminClient().from("payment_charge_attempts").select("id")
    .eq("id", attemptId).eq("studio_id", who.studioId).eq("appointment_id", appointmentId).not("visit_bill_id", "is", null).maybeSingle();
  if (own.error || !own.data) return refuse("not_found");
  const f = new FormData();
  f.set("attempt_id", attemptId);
  const r = await sendPaymentChargeReceiptAction(f);
  const state = await finish(who.studioId, appointmentId, r.ok || r.outcome === "already_sent" ? "receipt_sent" : "receipt_failed");
  const message = r.ok ? `Receipt sent to ${r.emailTo}.` : r.outcome === "already_sent" ? "This receipt was already sent." : r.error;
  return { ...state, ok: r.ok || r.outcome === "already_sent", note: { tone: r.ok || r.outcome === "already_sent" ? "ok" : "blocked", message } };
}
