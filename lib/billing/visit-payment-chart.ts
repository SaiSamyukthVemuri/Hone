import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { ATTEMPT_COLUMNS, holdsCardMoney, isExpiredNeverSent, type AttemptRow } from "@/lib/billing/appointment-card-guard";
import type { AppointmentPaymentState } from "@/lib/billing/appointment-payment-state";
import type { SessionPaymentEligibility } from "@/lib/billing/session-payment-types";
import { inferStripeLivemode } from "@/lib/stripe/server";

type ChartReader = Pick<ReturnType<typeof createAdminClient>, "from">;

// Constraint: 0394 lets a chart take one card payment, so a refunded chart cannot be charged again.
function rank(attempts: ReadonlyArray<AttemptRow>, livemode: boolean): number {
  const counted = attempts.filter((a) => a.visit_bill_id == null && (a.stripe_livemode === true || !livemode));
  if (counted.some((a) => holdsCardMoney(a, false))) return 0;
  if (counted.some((a) => holdsCardMoney(a, true) && !isExpiredNeverSent(a))) return 1;
  return counted.some((a) => a.status === "succeeded" && a.stripe_livemode === livemode) ? 3 : 2;
}

export function pickPaymentChart(newestFirst: ReadonlyArray<string>, attempts: ReadonlyArray<AttemptRow>, livemode: boolean): string | null {
  const ranked = newestFirst.map((id) => ({ id, rank: rank(attempts.filter((a) => a.session_id === id), livemode) }));
  return ranked.sort((a, b) => a.rank - b.rank)[0]?.id ?? null;
}

export async function visitPaymentChart(
  db: ChartReader,
  args: { studioId: string; appointmentId: string },
): Promise<{ ok: true; sessionId: string | null } | { ok: false }> {
  const charts = await db
    .from("sessions")
    .select("id")
    .eq("studio_id", args.studioId)
    .eq("appointment_id", args.appointmentId)
    .is("deleted_at", null)
    .neq("record_status", "void")
    .order("started_at", { ascending: false, nullsFirst: false })
    .order("id", { ascending: true });
  if (charts.error) return { ok: false };
  const ids = ((charts.data ?? []) as Array<{ id: string }>).map((c) => c.id);
  if (ids.length < 2) return { ok: true, sessionId: ids[0] ?? null };
  const attempts = await createAdminClient()
    .from("payment_charge_attempts")
    .select(ATTEMPT_COLUMNS)
    .eq("studio_id", args.studioId)
    .eq("charge_reason", "session_payment")
    .in("session_id", ids);
  if (attempts.error) return { ok: false };
  return { ok: true, sessionId: pickPaymentChart(ids, (attempts.data ?? []) as unknown as AttemptRow[], inferStripeLivemode()) };
}

export const PAID_ON_OTHER_CHART_REASON =
  "The card payment for this visit is on its other chart. The visit has one price, so nothing more is due here.";

const CARD_MONEY: ReadonlySet<AppointmentPaymentState> = new Set([
  "paid", "processing", "refunded", "refund_pending", "refund_action", "refund_needs_review", "refund_review",
]);

// Constraint: the charge is refused by the server in any case; this keeps the card from offering it.
export function eligibilityOnThisChart(
  eligibility: SessionPaymentEligibility | null,
  visitState: AppointmentPaymentState | null,
  hasOtherChart: boolean,
): SessionPaymentEligibility | null {
  if (!eligibility?.eligible || !hasOtherChart || !visitState || !CARD_MONEY.has(visitState)) return eligibility;
  if (eligibility.existingAttempts.some((a) => a.status === "succeeded" || a.status === "pending_stripe")) return eligibility;
  const { session, appointment, client, card, cardAuthorization, existingAttempts, jurisdiction } = eligibility;
  return { eligible: false, blockingReasons: [PAID_ON_OTHER_CHART_REASON], session, appointment, client, card, cardAuthorization, existingAttempts, jurisdiction };
}
