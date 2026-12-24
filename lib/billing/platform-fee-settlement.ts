import "server-only";
import type Stripe from "stripe";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { webhookStripe } from "@/lib/stripe/webhook-platform";
import { getSessionPaymentStripe } from "@/lib/stripe/session-payment-stripe";
import { recordOpsAlert, recordOpsAlertDurably } from "@/lib/ops/alerts";
import { dbErrorCode } from "@/lib/logging/error-class";
import { platformFeeNotInstalled, withinPlatformFeeReadLimit } from "@/lib/billing/platform-fee";
import { feeReturnsAgree, planFeeReturns, type FeeReturnedByHand, type FeeReturnOnPayment, type FeeTakenBack } from "@/lib/billing/platform-fee-returns";

const ROUTE = "lib/billing/platform-fee-settlement";
const PAYMENT_COLUMNS = "id, studio_id, client_id, amount_cents, currency, stripe_charge_id, stripe_account_id, stripe_livemode, platform_fee_cents, charged_at";

type FeePayment = {
  id: string; studio_id: string; client_id: string | null; amount_cents: number; currency: string; stripe_charge_id: string | null;
  stripe_account_id: string | null; stripe_livemode: boolean; platform_fee_cents: number | null; charged_at: string | null;
};

export type PlatformFeeSettlement = "no_fee" | "settled" | "waiting" | "review";

export class PlatformFeeWaitingError extends Error {
  constructor() {
    super("platform_fee_not_ready_at_stripe");
    this.name = "PlatformFeeWaitingError";
  }
}

// Constraint: the library's own limit is 80 seconds and two retries, longer than any caller here may run.
const LIMIT = { timeout: 15_000, maxNetworkRetries: 1 } as const;
type Connected = { stripeAccount: string } & typeof LIMIT;

const idOf = (value: string | { id: string } | null | undefined): string | null => (typeof value === "string" ? value : value?.id ?? null);

// Security: Dashboard means no Hone metadata AND no Hone refund record. All others count as Hone's.
async function honeRefundIds(payment: FeePayment): Promise<Set<string>> {
  const { data, error } = await withinPlatformFeeReadLimit(createAdminClient().rpc("platform_fee_hone_refund_ids", { p_attempt_id: payment.id }));
  if (error || !Array.isArray(data)) throw new Error(`platform_fee_refund_records_unreadable:${dbErrorCode(error)}`);
  return new Set(data as string[]);
}

async function feeRefunds(stripe: Stripe, feeId: string): Promise<Stripe.FeeRefund[]> {
  const list = await stripe.applicationFees.listRefunds(feeId, { limit: 100 }, LIMIT);
  if (list.has_more) throw new Error("platform_fee_returns_incomplete");
  return list.data;
}

const NOT_PAID_OUT = ["failed", "canceled"];

// Constraint: only the studio's entry for the failed refund says what Stripe took back.
function feeTakenBack(refund: Stripe.Refund, currency: string): FeeTakenBack | null | "unknown" {
  const entry = refund.failure_balance_transaction;
  if (!entry || typeof entry === "string") return "unknown";
  const parts = entry.fee_details.filter((d) => d.type === "application_fee");
  if (parts.some((d) => d.currency !== currency)) return "unknown";
  const amountCents = parts.reduce((n, d) => n + d.amount, 0);
  return amountCents > 0 ? { id: entry.id, refundId: refund.id, amountCents, created: entry.created } : null;
}

// Constraint: a part already on record, by Hone or the operator, is used and never counted twice.
async function recordedTakenBack(payment: FeePayment): Promise<Map<string, FeeTakenBack>> {
  const { data, error } = await createAdminClient().from("payment_charge_attempts").select("platform_fee_returns").eq("id", payment.id).eq("studio_id", payment.studio_id).maybeSingle();
  if (error) throw new Error(`platform_fee_returns_unreadable:${dbErrorCode(error)}`);
  const returns = (data?.platform_fee_returns ?? []) as Array<{ id: string; amount: number; created: number; failed_refund?: string }>;
  return new Map(returns.flatMap((r) => (r.failed_refund ? [[r.failed_refund, { id: r.id, refundId: r.failed_refund, amountCents: -r.amount, created: r.created }] as const] : [])));
}

// Constraint: as seen in both sandboxes, the studio's entry of a return by hand names the failed refund.
async function returnedByHand(stripe: Stripe, refundId: string, currency: string, connected: Connected): Promise<FeeReturnedByHand[]> {
  const list = await stripe.balanceTransactions.list({ source: refundId, limit: 100 }, connected);
  if (list.has_more) throw new Error("platform_fee_hand_returns_incomplete");
  return list.data.filter((t) => t.type === "adjustment" && t.reporting_category === "fee" && t.amount > 0 && t.currency === currency)
    .map((t) => ({ id: t.id, refundId, amountCents: t.amount, created: t.created }));
}

// Constraint: safe to repeat and to run twice at once; each Stripe refund has one idempotency key.
export async function settlePlatformFee(stripe: Stripe, payment: FeePayment, eventId?: string): Promise<PlatformFeeSettlement> {
  const feeCents = payment.platform_fee_cents;
  if (feeCents === null) return "no_fee";
  if (!payment.stripe_charge_id || !payment.stripe_account_id) return "waiting";
  const connected: Connected = { stripeAccount: payment.stripe_account_id, ...LIMIT };
  const review = async (event: string, message: string, details: Record<string, unknown>): Promise<PlatformFeeSettlement> => {
    // Constraint: the daily check comes back to the same payment, so the same facts are reported once.
    const dedupeKey = `${payment.id}:${JSON.stringify(details)}`;
    const kept = await recordOpsAlertDurably({
      severity: "critical", event, message, studioId: payment.studio_id, clientId: payment.client_id, stripeEventId: eventId, route: ROUTE, dedupeKey,
      safeDetails: { attempt_id: payment.id, stripe_charge_id: payment.stripe_charge_id, recorded_fee_cents: feeCents, ...details },
    });
    if (kept !== true) throw new Error("platform_fee_alert_unrecorded");
    return "review";
  };

  const charge = await stripe.charges.retrieve(payment.stripe_charge_id, { expand: ["application_fee"] }, connected);
  if (!charge.application_fee) {
    // Constraint: Stripe creates the fee object later; its amount is on the charge at once.
    if (charge.application_fee_amount === feeCents) return "waiting";
    return review("platform_fee_differs", "Stripe took another platform fee than Hone recorded for this payment. Nothing was changed.", { stripe_fee_cents: charge.application_fee_amount ?? null });
  }
  const fee = typeof charge.application_fee === "string" ? await stripe.applicationFees.retrieve(charge.application_fee, {}, LIMIT) : charge.application_fee;
  if (fee.amount !== feeCents || fee.currency !== payment.currency) {
    return review("platform_fee_differs", "Stripe took another platform fee than Hone recorded for this payment. Nothing was changed.", { stripe_fee_cents: fee.amount, stripe_fee_currency: fee.currency });
  }

  // Constraint: read fee refunds BEFORE refunds, so one arriving in between looks unfinished, not paid.
  const returned = new Map((await feeRefunds(stripe, fee.id)).map((f) => [f.id, f]));
  const known = await honeRefundIds(payment);
  const refundList = await stripe.refunds.list({ charge: payment.stripe_charge_id, limit: 100, expand: ["data.failure_balance_transaction"] }, connected);
  if (refundList.has_more) throw new Error("platform_fee_refunds_incomplete");
  const refunds = refundList.data.map((r) => ({
    id: r.id, amountCents: r.amount, created: r.created, status: r.status,
    byHone: known.has(r.id) || Object.keys(r.metadata ?? {}).some((k) => k.startsWith("hone_")),
  }));
  const asReturns = (): FeeReturnOnPayment[] =>
    [...returned.values()].map((f) => ({ id: f.id, amountCents: f.amount, created: f.created, forRefundId: f.metadata?.hone_stripe_refund_id ?? f.metadata?.hone_stripe_dispute_id ?? null }));

  const takenBack: FeeTakenBack[] = [];
  const failed = refundList.data.filter((x) => NOT_PAID_OUT.includes(x.status ?? ""));
  const onRecord = failed.length > 0 ? await recordedTakenBack(payment) : new Map<string, FeeTakenBack>();
  for (const r of failed) {
    const part = onRecord.get(r.id) ?? feeTakenBack(r, payment.currency);
    if (part && part !== "unknown") takenBack.push(part);
    if (part !== "unknown" || !refunds.some((x) => x.id === r.id && x.byHone) || !asReturns().some((f) => f.forRefundId === null)) continue;
    await markUnchecked(payment);
    return review("platform_fee_taken_back_unknown", "A refund by Hone failed, and Stripe does not say how much of the platform fee it took back. What was returned is unknown. Nothing was sent.", { stripe_refund_id: r.id });
  }

  // Constraint: only a lost dispute returns its share; an open or won one, or a mere inquiry, returns nothing.
  const disputeIds = new Set<string>();
  const noLongerLost: string[] = [];
  if (charge.disputed) {
    const disputes = await stripe.disputes.list({ charge: payment.stripe_charge_id, limit: 100 }, connected);
    if (disputes.has_more) throw new Error("platform_fee_disputes_incomplete");
    const returnedFor = new Set([...returned.values()].map((f) => f.metadata?.hone_stripe_dispute_id));
    noLongerLost.push(...disputes.data.filter((d) => d.status !== "lost" && returnedFor.has(d.id)).map((d) => d.id));
    for (const d of disputes.data.filter((x) => x.status === "lost")) {
      if (d.currency !== payment.currency) return review("platform_fee_dispute_currency", "A lost dispute is in another currency than the payment. The platform fee was not returned.", { stripe_dispute_id: d.id });
      disputeIds.add(d.id);
      refunds.push({ id: d.id, amountCents: d.amount, created: d.created, status: "succeeded", byHone: false });
    }
  }

  const byHand: FeeReturnedByHand[] = [];
  for (const t of takenBack.filter((x) => x.amountCents > 0)) byHand.push(...(await returnedByHand(stripe, t.refundId, payment.currency, connected)));

  const plan = planFeeReturns({ feeCents, paidCents: payment.amount_cents, refunds, returns: asReturns(), takenBack, byHand });
  if (plan.kind === "wait") return "waiting";
  for (const part of plan.send) {
    const made = await stripe.applicationFees.createRefund(
      fee.id,
      { amount: part.amountCents, metadata: { [disputeIds.has(part.refundId) ? "hone_stripe_dispute_id" : "hone_stripe_refund_id"]: part.refundId, hone_payment_charge_attempt_id: payment.id } },
      { idempotencyKey: `hone:platform_fee_return:${disputeIds.has(part.refundId) ? "dispute:" : ""}${part.refundId}`, ...LIMIT },
    );
    returned.set(made.id, made);
  }

  const returns = asReturns();
  const { data: result, error } = await createAdminClient().rpc("record_platform_fee_state", {
    p_attempt_id: payment.id, p_application_fee_id: fee.id, p_fee_cents: fee.amount,
    p_returns: [
      ...returns.map((f) => {
        const dispute = returned.get(f.id)?.metadata?.hone_stripe_dispute_id;
        return { id: f.id, amount: f.amountCents, created: f.created, ...(dispute ? { dispute } : {}) };
      }),
      ...takenBack.map((t) => ({ id: t.id, amount: -t.amountCents, created: t.created, failed_refund: t.refundId })),
      ...byHand.map((t) => ({ id: t.id, amount: t.amountCents, created: t.created, returned_for: t.refundId })),
    ],
  });
  if (error) throw new Error(`platform_fee_record_failed:${dbErrorCode(error)}`);
  // Constraint: the old figure is not Stripe's, so it is unknown until somebody looks.
  if (result !== "ok") await markUnchecked(payment);
  if (result !== "ok") return review("platform_fee_record_refused", "Hone could not record what Stripe holds for this payment's platform fee. What was returned is unknown.", { result });

  const takenBackCents = takenBack.reduce((n, t) => n + t.amountCents, 0);
  const returnedCents = returns.reduce((n, f) => n + f.amountCents, 0) - takenBackCents + byHand.reduce((n, t) => n + t.amountCents, 0);
  if (noLongerLost.length > 0) {
    return review(
      "platform_fee_dispute_no_longer_lost",
      "A dispute that was lost is not lost any more. Hone had returned its part of the platform fee, and the studio keeps it. Nothing was taken back.",
      { stripe_dispute_ids: noLongerLost.sort().join(","), returned_cents: returnedCents },
    );
  }
  const live = refunds.filter((r) => !NOT_PAID_OUT.includes(r.status ?? ""));
  if (live.every((r) => r.status === "succeeded") && !feeReturnsAgree({ feeCents, targetCents: plan.targetCents, returnedCents, refundCount: live.length, complete: plan.complete })) {
    return review("platform_fee_return_differs", "The platform fee returned at Stripe does not match what was refunded. Hone recorded Stripe's figure and sent nothing more.", { expected_return_cents: plan.targetCents, returned_cents: returnedCents, ...(takenBackCents > 0 ? { taken_back_cents: takenBackCents } : {}) });
  }
  return "settled";
}

// Constraint: the daily check looks again until the next settlement succeeds.
async function markUnchecked(payment: FeePayment): Promise<void> {
  const admin = createAdminClient();
  const { error } = await admin.from("payment_charge_attempts").update({ platform_fee_checked_at: null }).eq("id", payment.id).eq("studio_id", payment.studio_id);
  if (error) throw new Error(`platform_fee_mark_failed:${dbErrorCode(error)}`);
}

async function loadFeePayment(filter: { id: string; studioId: string } | { chargeId: string; studioId: string; accountId: string; livemode: boolean }): Promise<FeePayment | null> {
  let q = createAdminClient().from("payment_charge_attempts").select(PAYMENT_COLUMNS).eq("studio_id", filter.studioId);
  q = "id" in filter ? q.eq("id", filter.id) : q.eq("stripe_charge_id", filter.chargeId).eq("stripe_account_id", filter.accountId).eq("stripe_livemode", filter.livemode);
  const { data, error } = await withinPlatformFeeReadLimit(q.maybeSingle());
  if (platformFeeNotInstalled(error)) return null;
  if (error) throw new Error(`platform_fee_payment_unreadable:${dbErrorCode(error)}`);
  return data as FeePayment | null;
}

// Constraint: the refund is already done and saved, so nothing here may turn it into a failure.
export async function settlePlatformFeeAfterRefund(payment: { id: string; studioId: string; clientId: string | null }): Promise<void> {
  try {
    const row = await loadFeePayment({ id: payment.id, studioId: payment.studioId });
    if (!row || row.platform_fee_cents === null) return;
    await markUnchecked(row);
    await settlePlatformFee(await getSessionPaymentStripe(row.studio_id, "existing_account", { accountId: row.stripe_account_id as string, livemode: row.stripe_livemode }), row);
  } catch {
    await recordOpsAlert({
      severity: "warning", event: "platform_fee_return_unchecked", message: "The refund succeeded, but Hone could not yet read how much platform fee it returned. The Stripe event and the daily check repeat this.",
      studioId: payment.studioId, clientId: payment.clientId, route: ROUTE, safeDetails: { attempt_id: payment.id },
    });
  }
}

// Constraint: also with the fee switch off, so a payment that carried a fee still gets its part back.
export async function settlePlatformFeeForEvent(
  event: Stripe.Event,
  ctx: { studioId: string | null; stripeAccountId: string | null; livemode: boolean },
  loaded: (Omit<FeePayment, "platform_fee_cents"> & { platform_fee_cents?: number | null }) | null,
): Promise<PlatformFeeSettlement> {
  const object = event.data.object as Stripe.Charge | Stripe.Refund | Stripe.Dispute;
  if (!ctx.studioId || !ctx.stripeAccountId || ctx.livemode !== inferStripeLivemode()) return "no_fee";
  const chargeId = object.object === "charge" ? object.id : idOf(object.charge);
  if (!chargeId) return "no_fee";
  // Constraint: Stripe can open a dispute as already lost; any other new one is still open and returns nothing.
  if (event.type === "charge.dispute.created" && (object as Stripe.Dispute).status !== "lost") return "no_fee";
  if (object.object !== "dispute" && typeof loaded?.platform_fee_cents !== "number") return "no_fee";
  // Constraint: a refund event uses the row it already loaded; only a dispute, which loads none, reads here.
  const row = loaded?.stripe_charge_id === chargeId
    ? (loaded as FeePayment)
    : await loadFeePayment({ chargeId, studioId: ctx.studioId, accountId: ctx.stripeAccountId, livemode: ctx.livemode });
  if (!row || row.platform_fee_cents === null) return "no_fee";
  await markUnchecked(row);
  const stripe = webhookStripe();
  const outcome = await settlePlatformFee(stripe, row, event.id);
  if (outcome === "waiting") throw new PlatformFeeWaitingError();
  return outcome;
}

export const PLATFORM_FEE_CHECK_LIMIT = 100;
const CHECKS_AT_ONCE = 5;
const CHECK_AFTER_MS = 60 * 60 * 1000;
const MISSING_AFTER_MS = 24 * 60 * 60 * 1000;
export type PlatformFeeCheckSummary = { checked: number; settled: number; waiting: number; review: number; failed: number };
// Constraint: a bank can still decide long after the payment; older disputes are not asked for any more.
const DISPUTES_BACK_MS = 540 * 24 * 60 * 60 * 1000;
const DISPUTE_PAGES = 20;

async function connectedDisputes(stripe: Stripe, stripeAccount: string, now: Date): Promise<Stripe.Dispute[]> {
  const all: Stripe.Dispute[] = [];
  for (let page = 0; page < DISPUTE_PAGES; page++) {
    const list: Stripe.ApiList<Stripe.Dispute> = await stripe.disputes.list(
      { limit: 100, created: { gte: Math.floor((now.getTime() - DISPUTES_BACK_MS) / 1000) }, ...(all.length > 0 ? { starting_after: all[all.length - 1].id } : {}) },
      { stripeAccount, ...LIMIT },
    );
    all.push(...list.data);
    if (!list.has_more) return all;
  }
  throw new Error("platform_fee_disputes_incomplete");
}

type FeeAccount = { studio_id: string; stripe_account_id: string; payment_id: string };
type DisputedPayment = FeePayment & { platform_fee_returns: Array<{ dispute?: string }> | null };

// Constraint: finds a lost dispute whose event never came, and a returned one that is no longer lost.
export async function checkLostDisputes(now = new Date()): Promise<PlatformFeeCheckSummary> {
  const summary: PlatformFeeCheckSummary = { checked: 0, settled: 0, waiting: 0, review: 0, failed: 0 };
  const admin = createAdminClient();
  const accounts = await admin.rpc("platform_fee_accounts", { p_livemode: inferStripeLivemode() });
  if (platformFeeNotInstalled(accounts.error)) return summary;
  if (accounts.error) return { ...summary, failed: 1 };
  const check = async (account: FeeAccount) => {
    try {
      // Constraint: noted before asking, so a run that is cut off goes on with the next account.
      const asked = await admin.from("payment_charge_attempts").update({ platform_fee_disputes_asked_at: now.toISOString() }).eq("id", account.payment_id).eq("studio_id", account.studio_id).select("stripe_livemode").single();
      if (asked.error) throw new Error(`platform_fee_mark_failed:${dbErrorCode(asked.error)}`);
      const stripe = await getSessionPaymentStripe(account.studio_id, "existing_account", { accountId: account.stripe_account_id, livemode: asked.data.stripe_livemode });
      const disputes = await connectedDisputes(stripe, account.stripe_account_id, now);
      const charges = [...new Set(disputes.map((d) => idOf(d.charge)).filter((id): id is string => id !== null))];
      for (let i = 0; i < charges.length; i += 100) {
        const { data, error } = await admin.from("payment_charge_attempts").select(`${PAYMENT_COLUMNS}, platform_fee_returns`)
          .eq("studio_id", account.studio_id).eq("stripe_account_id", account.stripe_account_id).eq("stripe_livemode", inferStripeLivemode())
          .not("platform_fee_cents", "is", null).in("stripe_charge_id", charges.slice(i, i + 100));
        if (error) throw new Error(`platform_fee_payment_unreadable:${dbErrorCode(error)}`);
        for (const row of (data ?? []) as unknown as DisputedPayment[]) {
          const returnedFor = new Set((row.platform_fee_returns ?? []).map((r) => r.dispute));
          const open = disputes.some((d) => idOf(d.charge) === row.stripe_charge_id && (d.status === "lost") !== returnedFor.has(d.id));
          if (!open) continue;
          summary.checked++;
          try {
            // Constraint: unknown before anything is sent, so a failed save never leaves an old figure looking known.
            await markUnchecked(row);
            const outcome = await settlePlatformFee(stripe, row);
            summary[outcome === "no_fee" ? "settled" : outcome]++;
          } catch {
            summary.failed++;
          }
        }
      }
    } catch {
      summary.failed++;
    }
  };
  const rows = (accounts.data ?? []) as FeeAccount[];
  for (let i = 0; i < rows.length; i += CHECKS_AT_ONCE) await Promise.all(rows.slice(i, i + CHECKS_AT_ONCE).map(check));
  return summary;
}

// Constraint: with a studio it is that owner's own check now: no waiting hour, and it stops at the deadline.
export async function checkPlatformFees(now = new Date(), only?: { studioId: string; deadline: number }): Promise<PlatformFeeCheckSummary> {
  const summary: PlatformFeeCheckSummary = { checked: 0, settled: 0, waiting: 0, review: 0, failed: 0 };
  const admin = createAdminClient();
  // Constraint: longest untried first, so payments that never settle cannot keep newer ones out.
  let unchecked = admin.from("payment_charge_attempts").select(PAYMENT_COLUMNS)
    .eq("status", "succeeded").eq("stripe_livemode", inferStripeLivemode()).not("platform_fee_cents", "is", null).is("platform_fee_checked_at", null);
  unchecked = only ? unchecked.eq("studio_id", only.studioId) : unchecked.lt("charged_at", new Date(now.getTime() - CHECK_AFTER_MS).toISOString());
  const { data, error } = await unchecked.order("platform_fee_tried_at", { ascending: true, nullsFirst: true }).order("charged_at", { ascending: true }).limit(PLATFORM_FEE_CHECK_LIMIT);
  if (platformFeeNotInstalled(error)) return summary;
  if (error) return { ...summary, failed: 1 };
  // Constraint: no event tells Hone of a return by hand, so a payment with a fee taken again is asked about again.
  const again = await admin.rpc("platform_fee_taken_back_open", { p_livemode: inferStripeLivemode(), p_studio_id: only?.studioId ?? null, p_limit: PLATFORM_FEE_CHECK_LIMIT });
  const open = again.error || (again.data ?? []).length === 0 ? { data: [], error: again.error } : await admin.from("payment_charge_attempts").select(PAYMENT_COLUMNS).in("id", again.data as string[]);
  if (open.error) summary.failed++;
  const check = async (row: FeePayment) => {
    summary.checked++;
    try {
      const stripe = await getSessionPaymentStripe(row.studio_id, "existing_account", { accountId: row.stripe_account_id as string, livemode: row.stripe_livemode });
      const outcome = await settlePlatformFee(stripe, row);
      if (outcome === "settled" || outcome === "no_fee") summary.settled++;
      else if (outcome === "review") summary.review++;
      else {
        summary.waiting++;
        if (now.getTime() - Date.parse(row.charged_at ?? "") > MISSING_AFTER_MS) {
          await recordOpsAlertDurably({
            severity: "critical", event: "platform_fee_missing_at_stripe", message: "A day after this payment Stripe still shows no platform fee for it, or a refund's part of it is missing. Nothing was changed.",
            studioId: row.studio_id, clientId: row.client_id, route: ROUTE, dedupeKey: `${row.id}:${now.toISOString().slice(0, 10)}`, safeDetails: { attempt_id: row.id, stripe_charge_id: row.stripe_charge_id },
          });
        }
      }
    } catch {
      summary.failed++;
    }
  };
  const rows = [...(data ?? []), ...(open.data ?? [])] as FeePayment[];
  for (let i = 0; i < rows.length; i += CHECKS_AT_ONCE) {
    if (only && Date.now() >= only.deadline) break;
    const turn = rows.slice(i, i + CHECKS_AT_ONCE);
    // Constraint: noted just before each turn, so a run that is cut off goes on with the first untried one.
    const tried = await admin.from("payment_charge_attempts").update({ platform_fee_tried_at: now.toISOString() }).in("id", turn.map((row) => row.id));
    if (tried.error) return { ...summary, failed: summary.failed + 1 };
    await Promise.all(turn.map(check));
  }
  return summary;
}
