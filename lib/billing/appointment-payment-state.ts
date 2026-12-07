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

// Bounded, tenant-scoped batch loader for the dashboard/calendar checkout cell:
// given the visible appointment ids, return each appointment's coarse
// session_payment state WITHOUT an N+1. Two bounded queries total: sessions by
// appointment id, then attempts by session id, never a per-row lookup and never
// the full payment history. Read-only; no Stripe, no writes.

export type AppointmentPaymentState =
  | "paid"
  | "processing"
  | "refunded"
  | "free" // FREE-01: the studio deliberately prices this service at $0
  | "chargeable" // has a session, no terminal charge yet (or a retryable failure)
  | "no_session" // no treatment session for the appointment yet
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

/**
 * The display state for a live settlement: the method's state, except that a
 * collected amount BELOW the quote is the "part" state (a collected 0 is
 * still owed). A missing quote is
 * never assumed short or full: it keeps the method's state.
 */
export function settlementDisplayState(s: {
  method: SettlementMethod;
  amountCents: number;
  quotedAmountCents: number | null;
}): AppointmentPaymentState {
  const cover = settlementCoverage(s.method, s.amountCents, s.quotedAmountCents);
  // A collected method recorded with 0 against a known quote brought no money
  // in: that is still owed, not "part paid" (peer review C2). It is NOT
  // `settled_owing`: that state offers Checkout, which appointment_has_blocking_
  // settlement rejects for any collected method (Codex P2).
  if (cover.kind === "part" && s.amountCents <= 0) return "settled_collected_none";
  if (cover.kind === "part") return PART_STATE_BY_METHOD[s.method] ?? SETTLEMENT_STATE_BY_METHOD[s.method];
  return SETTLEMENT_STATE_BY_METHOD[s.method];
}

/** The one place the DB vocabulary maps onto the display vocabulary. */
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
  // PAY-SETTLE / 0187. The cents needed to tell a FULL refund from a partial
  // one. OPTIONAL, and absence is treated as "cannot prove full" — the same
  // fail-closed direction the SQL takes, and the reason a caller that omits
  // them can never accidentally unlock the replacement-payment route.
  amount_cents?: number | null;
  refund_amount_cents?: number | null;
};

/**
 * Did ALL of the money go back?
 *
 * `refund_status = 'succeeded'` says a refund SUCCEEDED, not that the whole
 * charge was returned: the schema's CHECK is
 * `refund_amount_cents <= amount_cents` and 0078 deliberately leaves room for
 * partial refunds. This is the SAME law `appointment_has_live_card_money`
 * applies in SQL and the payment card applies in the browser, stated once here
 * for the row state so all three agree.
 *
 * An unknown amount is NOT full. Guessing "probably full" is how a studio ends
 * up recorded as paid twice for money it is still holding.
 */
function isFullyRefunded(a: AttemptRow): boolean {
  if (a.refund_status !== "succeeded") return false;
  const amount = a.amount_cents;
  const refunded = a.refund_amount_cents;
  if (typeof amount !== "number" || typeof refunded !== "number") return false;
  return refunded >= amount;
}

// Pure reducer: the strongest terminal state wins (paid/refunded > processing >
// chargeable). Exported for unit testing without a database.
export function deriveAppointmentPaymentState(
  hasSession: boolean,
  attempts: ReadonlyArray<AttemptRow>,
  // FREE-01. Whether the authoritative price for this appointment is an
  // explicit $0. Deliberately ranked BELOW the terminal money states: if a
  // charge somehow already succeeded, the truthful thing to show is "Paid" or
  // "Refunded", not "free". It ranks ABOVE chargeable/no_session so a free
  // visit never offers Checkout.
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

// FREE-01. Which of these appointments are authoritatively FREE.
//
// Bounded and batched, never per-row: appointments -> services -> client
// pricing is three queries regardless of how many appointments are visible.
// It reuses the SAME pure resolver the payment surface uses, so a free visit
// on the Dashboard and a free visit on the session page can never disagree,
// and so custom-pricing precedence is honoured here too (a $0 menu service with
// a current positive client price is chargeable, not free).
// The free lookup must be able to say "I could not find out". Returning a bare
// Set made a failed read indistinguishable from an authoritative "nothing here
// is free", so the caller silently rendered Checkout without knowing the price.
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

  // Review 3778160194, same class as the authoritative loader (3777890267),
  // in the batched DISPLAY path. Every read here used to discard `error`, so a
  // failed query became "no rows". For client_pricing that inverts a price: a
  // $0 menu service overridden by a POSITIVE custom price resolves to `free`
  // once the custom rows vanish, and the Dashboard then shows "No payment
  // required" and suppresses Checkout for a visit that is genuinely chargeable.
  //
  // Freeness is a POSITIVE claim, so it must never be inferred from a read we
  // cannot vouch for. On any read failure this returns an empty set, nothing
  // is asserted to be free, and each appointment falls back to its ordinary
  // state. That is the safe direction: it shows Checkout rather than hiding it,
  // and it moves no money, because preparation and execution re-resolve
  // authoritatively and fail closed on their own.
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

  // client_pricing becomes owner-only through the Data API (0303), so this read uses the service role. Membership
  // and scope are proven by the RLS-scoped reads above (same studio; the client comes from that row, never from an
  // argument). OWNERSHIP is getAppointmentPaymentStates' `viewerIsOwner` refusal, which runs before this loader is reached.
  const { data: pricingRows, error: pricingError } = clientIds.length
    ? await createAdminClient()
        .from("client_pricing")
        .select("client_id, service_name, price_cents, notes, effective_from")
        .eq("studio_id", studioId)
        .in("client_id", clientIds)
    : { data: [] as never[], error: null };
  // The one Codex named: without this, a positive custom price silently
  // disappears and its $0 menu service reads as free.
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

// A visit with a split-payments BILL keeps a payment-management entry point whatever its coarse state is (paid, or unavailable while a card payment or refund is still with Stripe):
// the roster badge stays truthful and a separate "Manage payments" control opens the same checkout panel. Carried beside the states, keyed by the returned Map, so the state type and
// every exhaustive consumer of it stay unchanged (Codex P1 on #1827).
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

  // HON-44 / migration 0254: payment_charge_attempts and appointment_settlements
  // are owner-readable only. For a non-owner those reads return zero rows WITH
  // NO ERROR, which is indistinguishable from "no payment exists" and would
  // render a paid visit as chargeable or free. A non-owner is therefore told
  // `unavailable` for every id and no query is issued. `viewerIsOwner` is the
  // caller's explicit owner context, derived from the authenticated
  // practitioner's role and nowhere else.
  if (!viewerIsOwner) {
    for (const apptId of ids) out.set(apptId, "unavailable");
    return out;
  }

  const supabase = await createClient();

  // PERF-02. The settlement, free-visit and billed reads need only `ids`, so they
  // start now and run alongside the sessions -> attempts pair instead of three
  // waves after it. They are AWAITED exactly where they were, after the
  // transaction-truth check below, so that check still decides first and a
  // failed read still reads as unavailable. The no-op catch only marks a
  // rejection handled while nothing awaits it; the await below still sees it.
  const settlementLoadPromise = getAppointmentSettlements(studioId, ids, viewerIsOwner);
  const freeLoadPromise = getFreeAppointmentIds(studioId, ids, studioTimezone);
  const billedLoadPromise = readBilledVisits(supabase, studioId, ids);
  for (const pending of [settlementLoadPromise, freeLoadPromise, billedLoadPromise]) {
    pending.catch(() => undefined);
  }

  // 1) Sessions for these appointments (studio-scoped + RLS). One bounded query.
  // Review 3778292139, transaction state must be TRUSTWORTHY before freeness
  // may be applied. `deriveAppointmentPaymentState` returns
  // `isFree ? "free" : "no_session"` when hasSession is false, so a failed
  // sessions or attempts read (which collapses to an empty row set) combined
  // with a SUCCESSFUL pricing read renders "No payment required" over a real
  // pending_stripe or succeeded charge: inverting the precedence that ranks
  // processing/paid/refunded above free.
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

  // 2) session_payment attempts for those sessions. One bounded query.
  //
  // R-05 / REL-005. Mode-scoped, for the same reason every other payment read
  // is (0103 settings, 0104 cards, 0105 attempts). Migration 0105 deliberately
  // rescoped payment_charge_attempts_active_session_payment_uniq to
  // (session_id, stripe_livemode), so one TEST and one LIVE attempt may
  // legitimately coexist for the same session. This read had no mode
  // predicate, so `deriveAppointmentPaymentState` -- which returns on the FIRST
  // succeeded row and never looks at mode -- let pre-launch TEST history decide
  // a LIVE badge: a refunded test-mode attempt rendered "Refunded", a succeeded
  // one "Paid", an abandoned pending_stripe one a permanent "Processing", and
  // each of those suppressed Checkout on a chargeable appointment. The
  // session-detail surface has always read this ledger mode-scoped, so the two
  // surfaces could contradict each other.
  //
  // Scoped to the DEPLOYMENT mode (not the row's) because this loader answers
  // "what should this deployment show?", matching lib/dashboard/practice-metrics
  // and lib/billing/session-payment-eligibility. Read-only: prepare and execute
  // remain the authoritative money path and are untouched.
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

  // Reviews 3779063521 / 3779063523. THREE STAGES, and only trusted facts are
  // ever combined. Query-error awareness lives HERE, at the I/O boundary; the
  // pure reducer below stays free of Supabase concepts.
  //
  //   1. transaction truth , if either read failed we cannot know whether a
  //      pending / succeeded / refunded attempt exists, so every appointment is
  //      unavailable. Never assume absence.
  //   2. terminal states win: money that has actually moved outranks pricing,
  //      so a known Processing / Paid / Refunded is preserved even when the
  //      price cannot be loaded. The unavailable state is only for facts that
  //      genuinely depend on the failed read.
  //   3. pricing truth     : for the remaining appointments the answer depends
  //      on the price, so a failed pricing read is unavailable rather than a
  //      confident "chargeable".
  if (!transactionStateTrusted) {
    for (const apptId of ids) out.set(apptId, "unavailable");
    return out;
  }

  // PAY-SETTLE stage. Read ONCE for the whole batch, like every other read in
  // this loader. A failed read is `unavailable` rather than "nothing is
  // settled": an absence produced by a failed query is not a fact, and
  // rendering Checkout over a visit already recorded as paid in cash is exactly
  // the double-collection prompt this release removes.
  const settlementLoad = await settlementLoadPromise;

  const freeLoad = await freeLoadPromise;

  // HON-123. A visit with a split-payments BILL is paid when its ledger says nothing is owed and stays chargeable while something is: a $100 card
  // payment on a $225 visit is NOT "Paid" (that hid Checkout, so the balance could never be collected). A failed read is unavailable.
  const billedLoad = await billedLoadPromise;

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
    // Stage 2: resolved WITHOUT freeness, purely to see whether transaction
    // truth already settles this appointment.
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
    // HON-11. A FULL refund means Hone holds no card money for this visit, so
    // an outcome recorded afterwards (the client then paid cash, or the fee
    // was waived) is the current fact, exactly as the payment card reads it
    // (`cardMoneyHeld`). Returning `refunded_full` before the settlement was
    // consulted left the row on "Refunded" + "Record outcome" forever, over a
    // visit already settled. A failed settlement read keeps `refunded_full`:
    // the refund is a known fact and the route back stays open.
    //
    // `still_owes` is the exception (Codex P1 4301816524): `settled_owing`
    // offers Checkout, which promises a card charge, but the refunded
    // attempt is still `succeeded`, so eligibility blocks a replacement
    // charge and Checkout would open onto nothing. It keeps `refunded_full`.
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
    // Stage 2b: no Hone-verified money, so a practitioner attestation is the
    // strongest fact available. It outranks pricing (a waived $30 visit is
    // "Fee waived", not "No payment required") and it suppresses Checkout,
    // which is the entire product outcome: nobody has to run a fake payment to
    // make Checkout go away.
    if (!settlementLoad.ok) {
      out.set(apptId, "unavailable");
      continue;
    }
    const settlement = settlementLoad.byAppointmentId.get(apptId);
    if (settlement) {
      out.set(apptId, settlementDisplayState(settlement));
      continue;
    }
    // Stage 3: everything left depends on the current price.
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
