import "server-only";

import type { createClient } from "@/lib/supabase/server";
import { readInChunks } from "./in-chunks";

export type MoneyHandling = "counted" | "unavailable" | "quote" | "not_money" | "not_checked";

export const MONEY_FORMS: ReadonlyArray<{ table: string; form: string; handling: MoneyHandling; note: string; plain?: string }> = [
  { table: "practice_expenses", form: "Books expenses", handling: "not_money", note: "Owner bookkeeping only. Never settles or offsets a visit balance." },
  { table: "practice_recurring_expenses", form: "Books recurring expenses", handling: "not_money", note: "Owner bookkeeping only. Never settles or offsets a visit balance." },
  { table: "practice_external_income", form: "Books external income", handling: "not_money", note: "Owner bookkeeping only. Never settles or offsets a visit balance." },
  { table: "commission_adjustments", form: "commission bonuses and corrections", handling: "not_money", note: "What a studio owes its practitioners. Never settles or offsets a visit balance." },
  { table: "commission_payments", form: "commission marked as paid", handling: "not_money", note: "What a studio owes its practitioners. Never settles or offsets a visit balance." },
  { table: "commission_statement_lines", form: "commission statement lines", handling: "not_money", note: "What a studio owes its practitioners. Never settles or offsets a visit balance." },
  { table: "commission_statements", form: "commission statements", handling: "not_money", note: "What a studio owes its practitioners. Never settles or offsets a visit balance." },
  { table: "insurance_claims", form: "what a claim asks for and what is expected", handling: "not_money", note: "A claim is not a payment. Nothing here was received." },
  { table: "insurance_payments", form: "which claim an insurer's payment was for", handling: "not_money", note: "The money itself is the visit_external_payments row it names, counted there once." },
  { table: "practice_budgets", form: "Books budgets", handling: "not_money", note: "Owner bookkeeping only. Never settles or offsets a visit balance." },
  { table: "practice_finance_settings", form: "Books finance settings", handling: "not_money", note: "Owner bookkeeping only. Never settles or offsets a visit balance." },
  { table: "hone_studio_agreements", form: "what a studio owes Hone for its plan (0599)", handling: "not_money", note: "Between Hone and the studio. Never a client's money and never on a visit." },
  { table: "hone_money_entries", form: "what studios paid Hone for their plan, and Stripe's fees on it (0630)", handling: "not_money", note: "Hone's own subscription money. Never a client's money and never on a visit." },
  { table: "hone_subscription_changes", form: "price of a studio's plan at each change (0630)", handling: "not_money", note: "Hone's own subscription history. Never a client's money and never on a visit." },
  { table: "practice_stripe_records", form: "Stripe's fee records for Books", handling: "not_money", note: "Owner bookkeeping only. Never settles or offsets a visit balance." },
  { table: "practice_stripe_reads", form: "how far Books read Stripe's records", handling: "not_money", note: "Owner bookkeeping only. Never settles or offsets a visit balance." },
  { table: "payment_charge_attempts", form: "session card payment (succeeded)", handling: "counted", note: "amount minus a readable succeeded refund" },
  { table: "payment_charge_attempts", form: "card payment in flight (pending_stripe)", handling: "unavailable", note: "money may or may not have moved" },
  { table: "payment_charge_attempts", form: "refund succeeded, amount unreadable", handling: "unavailable", note: "AO1: not 'no refund'" },
  { table: "payment_charge_attempts", form: "refund pending or requiring action (ours or the provider's)", handling: "unavailable", note: "the refund may or may not have moved money" },
  { table: "payment_charge_attempts", form: "refund failed or canceled", handling: "counted", note: "the money stayed: the full charge is kept" },
  { table: "payment_charge_attempts", form: "charge on a soft-deleted session", handling: "unavailable", note: "U2: cannot be attributed to the visit" },
  { table: "payment_charge_attempts", form: "late-cancellation or no-show fee (succeeded or pending)", handling: "unavailable", note: "a fee is not a credit toward the session price" },
  { table: "payment_charge_attempts", form: "card money in two currencies, or not the studio's", handling: "unavailable", note: "U3: never summed" },
  { table: "manual_fee_charge_attempts", form: "manual late-cancel or no-show fee (succeeded or pending)", handling: "unavailable", note: "a fee, not a credit toward the session price" },
  { table: "visit_bills", form: "split-payments bill (the visit's one live bill)", handling: "counted", note: "HON-123: the bill total replaces the quote; read by billedOutstanding" },
  { table: "visit_external_payments", form: "cash (confirmed) or transfer (confirmed)", handling: "counted", note: "HON-123: confirmed money; a pending transfer is reserved and still owed; a voided one is nothing" },
  { table: "payment_refund_reviews", form: "a refund made in the Stripe dashboard on a billed visit, not yet confirmed by the owner", handling: "counted", note: "HON-122: while one is open the visit is unresolved (a refund in flight): the figure is unavailable, never paid" },
  { table: "payment_refunds", form: "refund or price reduction on a billed visit", handling: "counted", note: "HON-123: a succeeded refund is handed back; one pending at Stripe makes the figure unavailable" },
  { table: "payment_refund_failure_reviews", form: "an owner's mark that a failed refund was reviewed (0443)", handling: "not_money", note: "holds the refund's Stripe refund and event ids, who marked it and when; no amount, and a failed refund returned nothing" },
  { table: "appointment_settlements", form: "paid_cash, paid_e_transfer, paid_other_external", handling: "counted", note: "the amount collected; another currency is never summed" },
  { table: "appointment_settlements", form: "waived", handling: "counted", note: "owner-attested as owing nothing: the visit drops out" },
  { table: "appointment_settlements", form: "still_owes (a note)", handling: "not_money", note: "never creates or changes an amount" },
  { table: "sale_tax_lines", form: "the tax inside a bill or settlement", handling: "not_money", note: "0446: an audit split of money already counted on its visit bill or settlement; never summed again" },
  { table: "sessions", form: "price_paid_cents recorded on the session", handling: "unavailable", note: "shown on the client page; a paid amount this balance does not subtract" },
  { table: "services", form: "price", handling: "quote", note: "via resolveAuthoritativeSessionPaymentAmount" },
  { table: "client_pricing", form: "custom price", handling: "quote", note: "via resolveAuthoritativeSessionPaymentAmount" },
  { table: "appointment_payments", form: "booking-time charge, refund, dispute state", handling: "not_checked", note: "written by database functions; no app code reads it; RLS on, no policy", plain: "card charges taken when a booking was made, and their refunds" },
  { table: "stripe_charge_attempts", form: "appointment-level charge", handling: "not_checked", note: "legacy Connect phase 1; RLS on, no policy", plain: "older card charges recorded against an appointment" },
  { table: "stripe_refund_attempts", form: "appointment-level refund attempt", handling: "not_checked", note: "RLS on, no policy", plain: "card refunds that were attempted for an appointment" },
  { table: "stripe_refunds", form: "appointment-level refund", handling: "not_checked", note: "RLS on, no policy", plain: "card refunds recorded against an appointment" },
  { table: "stripe_disputes", form: "dispute or chargeback", handling: "not_checked", note: "RLS on, no policy; the label does not claim a final balance", plain: "card disputes and chargebacks" },
  { table: "hone_checkout_consents", form: "the monthly price an owner agreed to pay Hone (0602)", handling: "not_money", note: "the studio's own Hone subscription, never a visit or a client" },
  { table: "stripe_payment_audit", form: "audit copy of the four above", handling: "not_money", note: "no independent amount" },
  { table: "pending_booking_payment_sessions", form: "quoted price snapshot, card setup", handling: "not_money", note: "a card on file and a quote; no charge" },
  { table: "studios", form: "late_cancel_fee_cents / no_show_fee_cents", handling: "not_money", note: "policy amounts, not payments" },
  { table: "studio_payment_settings", form: "fee basis points, default currency", handling: "not_money", note: "configuration" },
  { table: "studio_payment_jurisdictions", form: "payment currency", handling: "not_money", note: "the studio's currency; compared against card money" },
  { table: "studio_payment_jurisdiction_changes", form: "currency change history", handling: "not_money", note: "audit history of the jurisdiction setting" },
  { table: "studio_platform_fee_settings", form: "rate of Hone's platform fee", handling: "not_money", note: "configuration; the studio pays the fee, never the client" },
  { table: "studio_platform_fee_acceptances", form: "accepted rate of Hone's platform fee", handling: "not_money", note: "the owner's acceptance; no amount" },
  { table: "studio_platform_fee_audit", form: "history of that rate", handling: "not_money", note: "audit history of the fee setting" },
  { table: "texting_limit_settings", form: "Hone's texting limits and the price of a message part", handling: "not_money", note: "0660: Hone's own cost limits at Twilio, no studio or client money" },
  { table: "studio_texting_costs", form: "what a studio's texting costs Hone at Twilio", handling: "not_money", note: "0660: Hone's own cost, never charged to a client or shown to a studio" },
  { table: "studio_platform_fee_stops", form: "operator's stop of that fee", handling: "not_money", note: "who, why and when; no amount" },
  { table: "record_keeping_sterile_items", form: "amount_purchased", handling: "not_money", note: "a supply quantity" },
];

type Supabase = Awaited<ReturnType<typeof createClient>>;

const IN_FLIGHT_OR_TAKEN = ["pending_stripe", "succeeded"];

export async function readOtherMoneyForms(
  supabase: Supabase,
  studioId: string,
  appointmentIds: readonly string[],
  livemode: boolean,
): Promise<{ ok: true; forms: Map<string, Set<string>> } | { ok: false }> {
  const [fees, manual] = await Promise.all([
    readInChunks<{ appointment_id: string | null }>(appointmentIds, (chunk) =>
      supabase
        .from("payment_charge_attempts")
        .select("appointment_id")
        .eq("studio_id", studioId)
        .in("charge_reason", ["late_cancellation_fee", "no_show_fee"])
        .in("status", IN_FLIGHT_OR_TAKEN)
        .eq("stripe_livemode", livemode)
        .in("appointment_id", chunk),
    ),
    readInChunks<{ appointment_id: string | null }>(appointmentIds, (chunk) =>
      supabase
        .from("manual_fee_charge_attempts")
        .select("appointment_id")
        .eq("studio_id", studioId)
        .in("status", IN_FLIGHT_OR_TAKEN)
        .eq("stripe_livemode", livemode)
        .in("appointment_id", chunk),
    ),
  ]);
  if (!fees.ok || !manual.ok) return { ok: false };
  const forms = new Map<string, Set<string>>();
  const add = (appt: string | null, form: string) => {
    if (appt) (forms.get(appt) ?? forms.set(appt, new Set()).get(appt)!).add(form);
  };
  for (const r of fees.rows) add(r.appointment_id, "fee_charge");
  for (const r of manual.rows) add(r.appointment_id, "manual_fee_charge");
  return { ok: true, forms };
}
