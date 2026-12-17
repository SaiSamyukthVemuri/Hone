/**
 * GOLDEN SPEC: a card charge attempt for a visit, from prepare to Stripe's outcome and a refund.
 *
 * Models (supabase/migrations unless named):
 *   0073 payment_charge_attempts_status_check ............... the status domain
 *   0394 payment_charge_attempts_active_session_payment_uniq  one ready|pending_stripe|succeeded session_payment per
 *                                                              (session, stripe_livemode), legacy rows only (visit_bill_id is null)
 *   0338 payment_charge_attempts_one_fee_per_appointment_uniq one active-or-collected manual fee per (appointment, mode), both fee types
 *   0187 claim_session_payment_charge_attempt ............... ready -> pending_stripe; refuses a non-chargeable reason, a
 *                                                              non-ready row, and a ready row already bound to a PaymentIntent
 *   0187 reconcile_card_payment_succeeded ................... ready|pending_stripe -> succeeded; terminal rows unchanged
 *   0240 reconcile_bound_payment_event ...................... identity binding (PaymentIntent, mode, amount); payment_failed:
 *                                                              ready|pending_stripe -> failed; refund evidence on succeeded rows only
 *   0187 retire_ready_card_attempts, 0394 cancel_split_card_attempt, manual-fee cancel: ready (no PaymentIntent) -> cancelled
 *   lib/billing/session-payment-charge.ts writeSucceededOutcome / writeFailedOutcome: pending_stripe -> succeeded | failed
 *   lib/billing/payment-refund.ts: refund_status null|failed -> pending_stripe, only before any provider refund was stamped
 *   lib/billing/live-charge-reason-allowlist.ts isChargeReasonAllowedInLive: the LIVE prepare gate (LIVE_POLICY below)
 *
 * SCOPE. Legacy single-payment visits only. A split-bill attempt (visit_bill_id not null, 0394) is excluded from the
 * per-session unique index by design and is governed instead by the 0394 visit-position capacity check ("never
 * over-collect"), which this model does not describe. Both indexes are per stripe_livemode, so one session can hold a
 * TEST and a LIVE attempt at once; "no double charge" is therefore per (session, mode). Test-mode money is not real.
 *
 * 'blocked' is in the CHECK domain but has no writer in the code (0073 calls it "reserved"): it stays in STATUSES and
 * no action produces it. The conformance test fails if a writer appears.
 *
 * `stripe` is Stripe's own truth about the PaymentIntent; the row's status is Hone's record of it. A PaymentIntent
 * exists only after a claim (`pi`), and the webhook identity check refuses any event for a row without one, so the
 * SQL-permitted edges ready -> succeeded and ready -> failed are unreachable (UNREACHABLE_BY_IDENTITY).
 *
 * Bounded to one session and one appointment with two attempts in all, across both modes: enough for a failed
 * attempt and its re-prepare, or two attempts racing in one family.
 */
import type { Machine } from "../machine";

export const STATUSES = ["ready", "pending_stripe", "succeeded", "failed", "cancelled", "blocked"] as const;
export type Status = (typeof STATUSES)[number];
/** The partial unique indexes' status predicate. */
export const ACTIVE_STATUSES: readonly Status[] = ["ready", "pending_stripe", "succeeded"];
export const TERMINAL_STATUSES: readonly Status[] = ["succeeded", "failed", "cancelled", "blocked"];
export const CHARGE_REASONS = ["session_payment", "no_show_fee", "late_cancellation_fee"] as const;
export type Reason = (typeof CHARGE_REASONS)[number];
export const FEE_REASONS: readonly Reason[] = ["no_show_fee", "late_cancellation_fee"];
/** claim_session_payment_charge_attempt's reason allowlist. */
export const CLAIMABLE_REASONS: readonly Reason[] = ["session_payment", "no_show_fee", "late_cancellation_fee"];

/**
 * The LIVE prepare gate, as the code is today.
 *
 * OPEN PRODUCT QUESTION (owner): late_cancellation_fee is allowed in LIVE mode for every studio, unconditionally
 * (live-charge-reason-allowlist.ts, #1526, "self-service after owner tier setup and enablement (0357)"), while the
 * same file's liveChargeReasonBlockMessage comment and older docs say a manual fee is allowed only for a studio on that
 * reason's own allowlist. This model records the code, not the docs; the conformance test pins it, so a change either way
 * must update this table.
 */
export const LIVE_POLICY: Record<Reason, "always" | "studio_allowlist"> = {
  session_payment: "always",
  late_cancellation_fee: "always",
  no_show_fee: "studio_allowlist",
};
export const liveAllowed = (reason: string, studioListed: boolean): boolean => {
  const p = (LIVE_POLICY as Record<string, string | undefined>)[reason];
  return p === "always" || (p === "studio_allowlist" && studioListed);
};

/** Status edges the code permits (each writer's SET target and WHERE source). */
export const CODE_EDGES = ["ready->pending_stripe", "ready->succeeded", "pending_stripe->succeeded", "ready->failed", "pending_stripe->failed", "ready->cancelled"];
/** Permitted by the SQL but unreachable: a ready row never carries a PaymentIntent, and every Stripe event needs one. */
export const UNREACHABLE_BY_IDENTITY = ["ready->succeeded", "ready->failed"];

const MAX_ATTEMPTS = 2;

export interface Attempt {
  reason: Reason;
  live: boolean;
  status: Status;
  /** stripe_payment_intent_id is bound */
  pi: boolean;
  /** Stripe's own outcome for the PaymentIntent */
  stripe: "succeeded" | "failed" | null;
  /** the first terminal status this row reached */
  firstTerminal: Status | null;
  /** times Hone recorded the capture (ledger) */
  captures: number;
  refund: "none" | "pending_stripe" | "succeeded" | "failed";
  /** stripe_refund_status stamped from provider evidence */
  providerRefund: "succeeded" | "failed" | null;
  /** refund_status ever reached succeeded */
  refundEverSucceeded: boolean;
}
export interface World {
  attempts: Attempt[];
  /** this studio is on HONE_NO_SHOW_FEE_LIVE_STUDIO_IDS */
  noShowListed: boolean;
}

export const set = (w: World, i: number, patch: Partial<Attempt>): World => ({
  ...w,
  attempts: w.attempts.map((a, j) => {
    if (j !== i) return a;
    const n = { ...a, ...patch };
    if (n.firstTerminal === null && TERMINAL_STATUSES.includes(n.status)) n.firstTerminal = n.status;
    if (n.refund === "succeeded") n.refundEverSucceeded = true;
    return n;
  }),
});
const each = (w: World, f: (a: Attempt, i: number) => World | null): World[] => w.attempts.flatMap((a, i) => f(a, i) ?? []);
const family = (r: Reason) => (r === "session_payment" ? "session" : "fee");
const active = (a: Attempt) => ACTIVE_STATUSES.includes(a.status);

/** Would the partial unique indexes accept a new ready row? */
export const indexAccepts = (w: World, reason: Reason, live: boolean) => !w.attempts.some((a) => a.live === live && active(a) && family(a.reason) === family(reason));

export type StripeEvent = "payment_intent.succeeded" | "payment_intent.payment_failed" | "refund.succeeded" | "refund.failed";
export const EVENTS: StripeEvent[] = ["payment_intent.succeeded", "payment_intent.payment_failed", "refund.succeeded", "refund.failed"];

/** Can Stripe deliver this event for this attempt? (The event exists, and it carries the bound PaymentIntent.) */
export const eventExists = (a: Attempt, ev: StripeEvent): boolean => {
  if (!a.pi) return false; // identity_mismatch: no bound PaymentIntent
  if (ev === "payment_intent.succeeded") return a.stripe === "succeeded";
  if (ev === "payment_intent.payment_failed") return a.stripe === "failed";
  return a.stripe === "succeeded" && a.refund !== "none"; // a refund was sent for a captured charge
};

/**
 * reconcile_bound_payment_event (0240) and the TS writeSucceededOutcome / writeFailedOutcome it backstops.
 * Returns the world unchanged for every refusal and replay.
 */
export function reconcile(w: World, i: number, ev: StripeEvent): World {
  const a = w.attempts[i];
  if (ev === "payment_intent.succeeded") {
    // reconcile_card_payment_succeeded: already_succeeded / terminal_mismatch change nothing
    return a.status === "ready" || a.status === "pending_stripe" ? set(w, i, { status: "succeeded", captures: a.captures + 1 }) : w;
  }
  if (ev === "payment_intent.payment_failed") {
    return a.status === "ready" || a.status === "pending_stripe" ? set(w, i, { status: "failed" }) : w;
  }
  const outcome = ev === "refund.succeeded" ? "succeeded" : "failed";
  if (a.status !== "succeeded") return w; // refund_evidence_refused
  if (a.refund === "succeeded" && outcome !== "succeeded") return w; // stale_observation
  if (a.providerRefund !== null && a.providerRefund !== outcome) return w; // terminal_refund_mismatch
  return set(w, i, { providerRefund: outcome, refund: outcome });
}

export const freshAttempt = (reason: Reason, live: boolean): Attempt => ({ reason, live, status: "ready", pi: false, stripe: null, firstTerminal: null, captures: 0, refund: "none", providerRefund: null, refundEverSucceeded: false });

/** Every prepare the code accepts: the LIVE gate, then the partial unique indexes. The parameters exist for must-fail mutants. */
export function prepare(w: World, gate: typeof liveAllowed = liveAllowed, index: typeof indexAccepts = indexAccepts): World[] {
  if (w.attempts.length >= MAX_ATTEMPTS) return [];
  return CHARGE_REASONS.flatMap((reason) =>
    [false, true].flatMap((live) => ((!live || gate(reason, w.noShowListed)) && index(w, reason, live) ? [{ ...w, attempts: [...w.attempts, freshAttempt(reason, live)] }] : [])),
  );
}

export function makeBillingModel(rec: typeof reconcile = reconcile): Machine<World> {
  return {
    name: "billing",
    init: [false, true].map((noShowListed) => ({ attempts: [], noShowListed })),
    actions: [
      { name: "prepare", next: (w) => prepare(w) },
      { name: "claim", next: (w) => each(w, (a, i) => (CLAIMABLE_REASONS.includes(a.reason) && a.status === "ready" && !a.pi ? set(w, i, { status: "pending_stripe" }) : null)) },
      // paymentIntents.create(confirm) with the attempt's idempotency key; its id is written back to the pending row
      { name: "sendToStripe", next: (w) => each(w, (a, i) => (a.status === "pending_stripe" && !a.pi ? set(w, i, { pi: true }) : null)) },
      { name: "stripeDecides", next: (w) => w.attempts.flatMap((a, i) => (a.pi && a.stripe === null ? [set(w, i, { stripe: "succeeded" }), set(w, i, { stripe: "failed" })] : [])) },
      // a definitive refusal with no PaymentIntent created: writeFailedOutcome on the pending row, nothing at Stripe
      { name: "refusedBeforeIntent", next: (w) => each(w, (a, i) => (a.status === "pending_stripe" && !a.pi ? set(w, i, { status: "failed" }) : null)) },
      { name: "cancel", next: (w) => each(w, (a, i) => (a.status === "ready" && !a.pi ? set(w, i, { status: "cancelled" }) : null)) },
      {
        name: "requestRefund",
        next: (w) => each(w, (a, i) => (a.status === "succeeded" && (a.refund === "none" || a.refund === "failed") && a.providerRefund === null ? set(w, i, { refund: "pending_stripe" }) : null)),
      },
      { name: "reconcile", next: (w) => w.attempts.flatMap((a, i) => EVENTS.filter((ev) => eventExists(a, ev)).map((ev) => rec(w, i, ev))) },
    ],
    invariants: [
      { name: "StatusInDomain", holds: (w) => w.attempts.every((a) => (STATUSES as readonly string[]).includes(a.status)) },
      {
        name: "OneActiveSessionPaymentPerMode",
        holds: (w) => [false, true].every((live) => w.attempts.filter((a) => a.live === live && a.reason === "session_payment" && active(a)).length <= 1),
      },
      { name: "OneActiveFeePerAppointmentAndMode", holds: (w) => [false, true].every((live) => w.attempts.filter((a) => a.live === live && FEE_REASONS.includes(a.reason) && active(a)).length <= 1) },
      { name: "TerminalStaysTerminal", holds: (w) => w.attempts.every((a) => a.firstTerminal === null || a.status === a.firstTerminal) },
      {
        name: "NoDoubleCharge",
        holds: (w) => [false, true].every((live) => (["session", "fee"] as const).every((f) => w.attempts.filter((a) => a.live === live && family(a.reason) === f && a.stripe === "succeeded").length <= 1)),
      },
      { name: "SucceededOnlyWhenStripeSucceeded", holds: (w) => w.attempts.every((a) => a.status !== "succeeded" || a.stripe === "succeeded") },
      { name: "IntentOnlyAfterClaim", holds: (w) => w.attempts.every((a) => !a.pi || a.status !== "ready") },
      { name: "CaptureRecordedOnce", holds: (w) => w.attempts.every((a) => a.captures === (a.status === "succeeded" ? 1 : 0)) },
      { name: "RefundOnlyOfSucceeded", holds: (w) => w.attempts.every((a) => (a.refund === "none" && a.providerRefund === null) || a.status === "succeeded") },
      { name: "SucceededRefundIsFinal", holds: (w) => w.attempts.every((a) => !a.refundEverSucceeded || a.refund === "succeeded") },
      { name: "LiveFeeOnlyWhenReleased", holds: (w) => w.attempts.every((a) => !a.live || liveAllowed(a.reason, w.noShowListed)) },
      {
        name: "ReconcileIdempotent",
        holds: (w) => w.attempts.every((a, i) => EVENTS.filter((ev) => eventExists(a, ev)).every((ev) => {
          const once = rec(w, i, ev);
          return JSON.stringify(rec(once, i, ev)) === JSON.stringify(once);
        })),
      },
    ],
  };
}

export const billingModel = makeBillingModel();
export const statusesOf = (w: World): string[] => w.attempts.map((a) => a.status);
