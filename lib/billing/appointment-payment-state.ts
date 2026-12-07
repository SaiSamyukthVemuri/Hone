import "server-only";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { resolveAuthoritativeSessionPaymentAmount } from "@/lib/billing/session-payment-amount";
import { todayInTz } from "@/lib/booking/tz";
import { getAppointmentSettlements } from "@/lib/billing/appointment-settlement";
import type { SettlementMethod } from "@/lib/billing/settlement-types";
import { settlementCoverage } from "@/lib/billing/settlement-coverage";
import { readBilledVisits, billedPaymentState } from "@/lib/billing/billed-visits";

export type AppointmentPaymentState =
  | "paid"
  | "processing"
  | "refunded"
  | "free"
  | "chargeable"
  | "no_session"
  // Reviews 3779063521 / 3779063523. A read this state DEPENDS ON failed, so
  // Hone does not know. This is deliberately its own state rather than being
  // folded into no_session / chargeable / free: an absence produced by a failed
  // query is not a fact, and each of those three is an affirmative claim.
  // Collapsing a failure into any of them previously rendered Checkout over an
  // unknown price, or hid a pending/paid/refunded charge behind "no session".
  | "unavailable"
  // A split-payment visit with a refund made in the Stripe dashboard that the owner has not confirmed: shown as exactly that, never as
  // "Payment status unavailable" (the money is known; it is waiting on the owner). "Manage payments" opens the review.
  | "refund_review"
  // PAY-SETTLE / 0187. A practitioner-ATTESTED disposition. Deliberately FIVE
  // separate states rather than one "settled": the whole point of the release
  // is that cash, an e-transfer, some other arrangement, a waiver and an
  // outstanding balance are different financial facts, and a UI that renders
  // them identically has re-collapsed the distinction the schema went to
  // trouble to keep.
  //
  // Ranked BELOW the Hone-verified money states on purpose. If a card charge
  // succeeded, "Paid" is the truthful badge and an attestation does not outrank
  // it — the same precedence that already lets a succeeded charge outrank a $0
  // price, and what makes "still owes" followed by a card payment resolve
  // itself without anybody retiring the older record.
  | "settled_cash"
  | "settled_e_transfer"
  | "settled_other"
  // HON-45. A collected outcome whose amount is BELOW the quoted price. The
  // badge must not say the visit is paid; display only, no Checkout, no total.
  | "settled_cash_part"
  | "settled_e_transfer_part"
  | "settled_other_part"
  | "settled_waived"
  | "settled_owing"
  // A collected method recorded with 0 against a known quote: unpaid, so it
  // reads "Still owes", but 0187 blocks Checkout for every collected method
  // whatever the amount, so unlike `settled_owing` it offers no Checkout.
  | "settled_collected_none"
  // PAY-SETTLE / 0187. A refund that PROVABLY returned the whole charge.
  //
  // Split from `refunded` because the two differ in exactly one consequence:
  // the studio is holding no card money any more, so a replacement payment can
  // truthfully be recorded. `refunded` is kept for a refund that succeeded
  // without proving full repayment (a partial one, or one whose amount we
  // cannot read) and offers no such route.
  //
  // Both still PRESENT as "Refunded": the distinction is about what may be
  // DONE next, not about what happened, and the card fact and the refund fact
  // are unchanged either way.
  | "refunded_full";

const PART_STATE_BY_METHOD: Partial<Record<SettlementMethod, AppointmentPaymentState>> = {
  paid_cash: "settled_cash_part",
  paid_e_transfer: "settled_e_transfer_part",
  paid_other_external: "settled_other_part",
};

export function settlementDisplayState(s: {
  method: SettlementMethod;
  amountCents: number;
  quotedAmountCents: number | null;
}): AppointmentPaymentState {
  const cover = settlementCoverage(s.method, s.amountCents, s.quotedAmountCents);
  if (cover.kind === "part" && s.amountCents <= 0) return "settled_collected_none";
  if (cover.kind === "part") return PART_STATE_BY_METHOD[s.method] ?? SETTLEMENT_STATE_BY_METHOD[s.method];
  return SETTLEMENT_STATE_BY_METHOD[s.method];
}

export const SETTLEMENT_STATE_BY_METHOD: Record<
  SettlementMethod,
  AppointmentPaymentState
> = {
  paid_cash: "settled_cash",
  paid_e_transfer: "settled_e_transfer",
  paid_other_external: "settled_other",
  waived: "settled_waived",
  still_owes: "settled_owing",
};

type AttemptRow = {
  status: string | null;
  refund_status: string | null;
  amount_cents?: number | null;
  refund_amount_cents?: number | null;
};

function isFullyRefunded(a: AttemptRow): boolean {
  if (a.refund_status !== "succeeded") return false;
  const amount = a.amount_cents;
  const refunded = a.refund_amount_cents;
  if (typeof amount !== "number" || typeof refunded !== "number") return false;
  return refunded >= amount;
}

export function deriveAppointmentPaymentState(
  hasSession: boolean,
  attempts: ReadonlyArray<AttemptRow>,
  isFree = false,
): AppointmentPaymentState {
  if (!hasSession) return isFree ? "free" : "no_session";
  let processing = false;
  for (const a of attempts) {
    if (a.status === "succeeded") {
      if (a.refund_status !== "succeeded") return "paid";
      return isFullyRefunded(a) ? "refunded_full" : "refunded";
    }
    if (a.status === "pending_stripe") processing = true;
  }
  if (processing) return "processing";
  if (isFree) return "free";
  return "chargeable";
}

export type FreeAppointmentIdsLoad =
  | { ok: true; freeAppointmentIds: Set<string> }
  | { ok: false };

async function getFreeAppointmentIds(
  studioId: string,
  appointmentIds: ReadonlyArray<string>,
  studioTimezone: string,
): Promise<FreeAppointmentIdsLoad> {
  const free = new Set<string>();
  if (appointmentIds.length === 0) return { ok: true, freeAppointmentIds: free };
  const supabase = await createClient();

  // Constraint: a failed read is never treated as no rows; that would invert a price.
  const { data: apptRows, error: apptError } = await supabase
    .from("appointments")
    .select("id, client_id, service_id, duration_minutes")
    .eq("studio_id", studioId)
    .in("id", [...appointmentIds]);
  if (apptError) return { ok: false };
  const appts = (apptRows ?? []) as Array<{
    id: string;
    client_id: string | null;
    service_id: string | null;
    duration_minutes: number | null;
  }>;
  if (appts.length === 0) return { ok: true, freeAppointmentIds: free };

  const serviceIds = [...new Set(appts.map((a) => a.service_id).filter(Boolean))] as string[];
  const clientIds = [...new Set(appts.map((a) => a.client_id).filter(Boolean))] as string[];

  const { data: serviceRows, error: serviceError } = serviceIds.length
    ? await supabase
        .from("services")
        .select("id, name, price_cents")
        .eq("studio_id", studioId)
        .in("id", serviceIds)
    : { data: [] as never[], error: null };
  if (serviceError) return { ok: false };
  const serviceById = new Map<string, { name: string; price_cents: number | null }>();
  for (const r of (serviceRows ?? []) as Array<{
    id: string;
    name: string;
    price_cents: number | null;
  }>) {
    serviceById.set(r.id, { name: r.name, price_cents: r.price_cents });
  }

  // Security: service-role read; studio and client come from the RLS-scoped rows above, never from arguments.
  const { data: pricingRows, error: pricingError } = clientIds.length
    ? await createAdminClient()
        .from("client_pricing")
        .select("client_id, service_name, price_cents, notes, effective_from")
        .eq("studio_id", studioId)
        .in("client_id", clientIds)
    : { data: [] as never[], error: null };
  if (pricingError) return { ok: false };
  const pricingByClient = new Map<
    string,
    Array<{ service_name: string; price_cents: number; notes: string | null; effective_from: string }>
  >();
  for (const r of (pricingRows ?? []) as Array<{
    client_id: string;
    service_name: string;
    price_cents: number;
    notes: string | null;
    effective_from: string;
  }>) {
    const bucket = pricingByClient.get(r.client_id) ?? [];
    bucket.push({
      service_name: r.service_name,
      price_cents: r.price_cents,
      notes: r.notes,
      effective_from: r.effective_from,
    });
    pricingByClient.set(r.client_id, bucket);
  }

  const today = todayInTz(studioTimezone);
  for (const a of appts) {
    const svc = a.service_id ? serviceById.get(a.service_id) : null;
    const result = resolveAuthoritativeSessionPaymentAmount({
      service: svc ? { name: svc.name, price_cents: svc.price_cents } : null,
      appointmentDurationMinutes: a.duration_minutes ?? null,
      customPricing: a.client_id ? (pricingByClient.get(a.client_id) ?? []) : [],
      today,
    });
    if (result.kind === "free") free.add(a.id);
  }
  return { ok: true, freeAppointmentIds: free };
}

const BILLED_IDS = new WeakMap<object, Set<string>>();
export function isBilledVisit(states: ReadonlyMap<string, AppointmentPaymentState>, appointmentId: string): boolean {
  return BILLED_IDS.get(states)?.has(appointmentId) ?? false;
}

export async function getAppointmentPaymentStates(
  studioId: string,
  appointmentIds: ReadonlyArray<string>,
  studioTimezone: string,
  viewerIsOwner: boolean,
): Promise<Map<string, AppointmentPaymentState>> {
  const out = new Map<string, AppointmentPaymentState>();
  const billedIds = new Set<string>();
  BILLED_IDS.set(out, billedIds);
  const ids = [...new Set(appointmentIds)].filter(Boolean);
  if (ids.length === 0) return out;

  if (!viewerIsOwner) {
    for (const apptId of ids) out.set(apptId, "unavailable");
    return out;
  }

  const supabase = await createClient();

  const { data: sessionRows, error: sessionError } = await supabase
    .from("sessions")
    .select("id, appointment_id")
    .eq("studio_id", studioId)
    .in("appointment_id", ids)
    .is("deleted_at", null);

  const sessionToAppt = new Map<string, string>();
  const apptHasSession = new Set<string>();
  for (const s of (sessionRows ?? []) as Array<{
    id: string;
    appointment_id: string | null;
  }>) {
    if (!s.appointment_id) continue;
    sessionToAppt.set(s.id, s.appointment_id);
    apptHasSession.add(s.appointment_id);
  }

  let attemptsUntrusted = false;
  const attemptsByAppt = new Map<string, AttemptRow[]>();
  const sessionIds = [...sessionToAppt.keys()];
  if (sessionIds.length > 0) {
    const { data: attemptRows, error: attemptError } = await supabase
      .from("payment_charge_attempts")
      .select(
        "session_id, status, refund_status, amount_cents, refund_amount_cents",
      )
      .eq("studio_id", studioId)
      .eq("charge_reason", "session_payment")
      .eq("stripe_livemode", inferStripeLivemode())
      .in("session_id", sessionIds)
      // HON-65: the reducer returns on the FIRST succeeded row, so the order must be fixed. The dashboard's unpaid check reads in the same order.
      .order("created_at", { ascending: true })
      .order("id", { ascending: true });
    if (attemptError) attemptsUntrusted = true;
    for (const a of (attemptRows ?? []) as Array<{
      session_id: string;
      status: string | null;
      refund_status: string | null;
      amount_cents: number | null;
      refund_amount_cents: number | null;
    }>) {
      const apptId = sessionToAppt.get(a.session_id);
      if (!apptId) continue;
      const bucket = attemptsByAppt.get(apptId) ?? [];
      bucket.push({
        status: a.status,
        refund_status: a.refund_status,
        amount_cents: a.amount_cents,
        refund_amount_cents: a.refund_amount_cents,
      });
      attemptsByAppt.set(apptId, bucket);
    }
  }

  const transactionStateTrusted = !sessionError && !attemptsUntrusted;

  if (!transactionStateTrusted) {
    for (const apptId of ids) out.set(apptId, "unavailable");
    return out;
  }

  const settlementLoad = await getAppointmentSettlements(studioId, ids, viewerIsOwner);

  const freeLoad = await getFreeAppointmentIds(studioId, ids, studioTimezone);

  const billedLoad = await readBilledVisits(supabase, studioId, ids);

  for (const apptId of ids) {
    const bill = billedLoad.ok ? billedLoad.billed.get(apptId) : undefined;
    if (!billedLoad.ok) {
      out.set(apptId, "unavailable");
      continue;
    }
    if (bill) {
      billedIds.add(apptId);
      if (bill.reviewOpen) { out.set(apptId, "refund_review"); continue; }
      out.set(apptId, billedPaymentState(bill, bill.cards ? bill.cards.map((c) => ({ status: c.status, amount_cents: c.amountCents, currency: c.currency })) : (attemptsByAppt.get(apptId) ?? [])));
      continue;
    }
    const hasSession = apptHasSession.has(apptId);
    const attempts = attemptsByAppt.get(apptId) ?? [];
    const transactionOnly = deriveAppointmentPaymentState(
      hasSession,
      attempts,
      false,
    );
    if (
      transactionOnly === "paid" ||
      transactionOnly === "refunded" ||
      transactionOnly === "processing"
    ) {
      out.set(apptId, transactionOnly);
      continue;
    }
    if (transactionOnly === "refunded_full") {
      const settlement = settlementLoad.ok
        ? settlementLoad.byAppointmentId.get(apptId)
        : undefined;
      out.set(
        apptId,
        settlement && settlement.method !== "still_owes"
          ? settlementDisplayState(settlement)
          : "refunded_full",
      );
      continue;
    }
    if (!settlementLoad.ok) {
      out.set(apptId, "unavailable");
      continue;
    }
    const settlement = settlementLoad.byAppointmentId.get(apptId);
    if (settlement) {
      out.set(apptId, settlementDisplayState(settlement));
      continue;
    }
    if (!freeLoad.ok) {
      out.set(apptId, "unavailable");
      continue;
    }
    out.set(
      apptId,
      deriveAppointmentPaymentState(
        hasSession,
        attempts,
        freeLoad.freeAppointmentIds.has(apptId),
      ),
    );
  }

  return out;
}
