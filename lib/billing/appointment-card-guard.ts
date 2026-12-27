import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { isPreparedChargeExpired } from "@/lib/billing/prepared-charge-expiry-rule";

export type AppointmentCardGuard = "clear" | "card_money_elsewhere" | "unavailable";

export const CARD_MONEY_ELSEWHERE_ERROR =
  "This visit already has a card payment on another chart. Check the visit's payments before charging again.";
export const CARD_GUARD_UNAVAILABLE_ERROR =
  "The visit's card payments could not be checked, so nothing was charged. Refresh and try again.";

export type AttemptRow = {
  id: string;
  created_at: string | null;
  session_id: string | null;
  status: string | null;
  stripe_livemode: boolean | null;
  stripe_payment_intent_id: string | null;
  charged_at: string | null;
  refund_status: string | null;
  refund_amount_cents: number | null;
  amount_cents: number | null;
  visit_bill_id: string | null;
};

export const ATTEMPT_COLUMNS =
  "id, created_at, session_id, status, stripe_livemode, stripe_payment_intent_id, charged_at, refund_status, refund_amount_cents, amount_cents, visit_bill_id";

function rowsOf<T>(data: unknown): T[] {
  if (Array.isArray(data)) return data as T[];
  return data ? [data as T] : [];
}

export function holdsCardMoney(a: AttemptRow, countPrepared: boolean): boolean {
  if (a.status === "pending_stripe") return true;
  if (a.status === "ready") return countPrepared || a.stripe_payment_intent_id != null || a.charged_at != null;
  if (a.status === "succeeded") {
    const fullyRefunded = a.refund_status === "succeeded" && (a.refund_amount_cents ?? 0) >= (a.amount_cents ?? 0);
    return !fullyRefunded;
  }
  return false;
}

export function isExpiredNeverSent(a: AttemptRow): boolean {
  return a.stripe_payment_intent_id == null && a.charged_at == null && isPreparedChargeExpired(a);
}

// Constraint: one unbilled card charge per visit, on any chart incl. deleted; billed ones follow the bill.
export async function checkAppointmentCardMoney(args: {
  studioId: string;
  appointmentId: string;
  sessionId: string;
  livemode: boolean;
  countPrepared: boolean;
  excludeAttemptId?: string;
}): Promise<AppointmentCardGuard> {
  const admin = createAdminClient();

  const charts = await admin
    .from("sessions")
    .select("id")
    .eq("studio_id", args.studioId)
    .eq("appointment_id", args.appointmentId);
  if (charts.error) return "unavailable";
  const chartIds = rowsOf<{ id: string }>(charts.data).map((c) => c.id);

  const byVisit = await admin
    .from("payment_charge_attempts")
    .select(ATTEMPT_COLUMNS)
    .eq("studio_id", args.studioId)
    .eq("charge_reason", "session_payment")
    .eq("appointment_id", args.appointmentId);
  if (byVisit.error) return "unavailable";
  const attempts = rowsOf<AttemptRow>(byVisit.data);
  if (chartIds.length > 0) {
    const byChart = await admin
      .from("payment_charge_attempts")
      .select(ATTEMPT_COLUMNS)
      .eq("studio_id", args.studioId)
      .eq("charge_reason", "session_payment")
      .in("session_id", chartIds);
    if (byChart.error) return "unavailable";
    attempts.push(...rowsOf<AttemptRow>(byChart.data));
  }

  const blocking = attempts.some(
    (a) =>
      a.id !== args.excludeAttemptId &&
      a.session_id !== args.sessionId &&
      a.visit_bill_id == null &&
      (a.stripe_livemode === true || !args.livemode) &&
      holdsCardMoney(a, args.countPrepared),
  );
  return blocking ? "card_money_elsewhere" : "clear";
}

export const CHART_HOLDS_CARD_MONEY_ERROR =
  "This chart holds a card payment, or one being taken, so it can't be deleted. Refund the payment in full or cancel the prepared payment first, or keep the chart.";
export const CHART_CARD_CHECK_UNAVAILABLE_ERROR =
  "The chart's card payments could not be checked, so nothing was deleted. Reload the page and try again.";

export async function checkChartCardMoney(args: { studioId: string; sessionId: string }): Promise<"clear" | "holds_card_money" | "unavailable"> {
  const { data, error } = await createAdminClient()
    .from("payment_charge_attempts")
    .select(ATTEMPT_COLUMNS)
    .eq("studio_id", args.studioId)
    .eq("charge_reason", "session_payment")
    .eq("session_id", args.sessionId);
  if (error) return "unavailable";
  return rowsOf<AttemptRow>(data).some((a) => holdsCardMoney(a, true) && !isExpiredNeverSent(a)) ? "holds_card_money" : "clear";
}
