import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import type Stripe from "stripe";

import {
  checkAgainstHone,
  depositOwnEntries,
  explainDeposit,
  honeCheckedEntries,
  isDepositId,
  parseDepositEntry,
  parseDepositHead,
  type DepositEntry,
  type DepositExplanation,
  type DepositHead,
  type HoneCheck,
  type HoneMoneyRecord,
  type HoneMoneyState,
} from "@/lib/billing/deposit";
import { depositsEnabled } from "@/lib/billing/deposits-gate";
import { clientDisplayName } from "@/lib/clients/identity";
import { readInChunks } from "@/lib/dashboard/in-chunks";
import { stripeErrorFields } from "@/lib/logging/error-class";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { getSessionPaymentStripe } from "@/lib/stripe/session-payment-stripe";
import { readAccountBinding } from "@/lib/stripe/studio-platform";
import { createClient } from "@/lib/supabase/server";

const DEPOSITS_PER_PAGE = 20;
const ENTRIES_PER_CALL = 100;
export const MAX_ENTRY_CALLS = 20;
const READ_LIMITS = { timeout: 10_000, maxNetworkRetries: 1 } as const;

type Refused = { access: "refused" };
type Unavailable = { access: "granted"; ok: false; reason: "not_connected" | "read_failed" };

export type DepositListRead =
  | Refused
  | Unavailable
  | { access: "granted"; ok: true; deposits: readonly DepositHead[]; unreadable: number; next: string | null; testMode: boolean };

export type DepositRead =
  | Refused
  | Unavailable
  | { access: "granted"; ok: false; reason: "not_found" }
  | { access: "granted"; ok: false; reason: "too_many_entries"; head: DepositHead }
  | { access: "granted"; ok: true; testMode: boolean; head: DepositHead; detail: null }
  | {
      access: "granted";
      ok: true;
      testMode: boolean;
      head: DepositHead;
      detail: {
        explanation: DepositExplanation;
        entries: readonly DepositEntry[];
        check: HoneCheck | null;
        clientOf: Readonly<Record<string, { id: string; displayName: string | null }>>;
      };
    };

type Viewer = { readonly role: string };
type Connected = { stripe: Stripe; accountId: string; livemode: boolean };

const unavailable = (reason: Unavailable["reason"]): Unavailable => ({ access: "granted", ok: false, reason });

function logReadFailure(event: string, studioId: string, failure: ReturnType<typeof stripeErrorFields>): void {
  console.error(JSON.stringify({ event, studioId, ...failure }));
}

// Security: the connected account comes from the studio's own payment settings, never from the address or a form.
async function connect(studioId: string): Promise<Connected | Unavailable> {
  const livemode = inferStripeLivemode();
  const binding = await readAccountBinding(studioId, livemode);
  if (binding === "read_failed") return unavailable("read_failed");
  if (!binding.bound) return unavailable("not_connected");
  try {
    const stripe = await getSessionPaymentStripe(studioId, "existing_account", { accountId: binding.accountId, livemode });
    return { stripe, accountId: binding.accountId, livemode };
  } catch (err) {
    logReadFailure("deposits_connect_failed", studioId, stripeErrorFields(err));
    return unavailable("read_failed");
  }
}

export async function loadDeposits(viewer: Viewer, studio: { readonly id: string }, after: string | null): Promise<DepositListRead> {
  if (viewer.role !== "owner" || !depositsEnabled()) return { access: "refused" };
  const c = await connect(studio.id);
  if (!("stripe" in c)) return c;
  const { stripe, accountId, livemode } = c;
  try {
    const page = await stripe.payouts.list(
      { limit: DEPOSITS_PER_PAGE, ...(isDepositId(after) ? { starting_after: after } : {}) },
      { stripeAccount: accountId, ...READ_LIMITS },
    );
    const ours = page.data.filter((p) => p.livemode === livemode);
    const deposits = ours.map(parseDepositHead).filter((d): d is DepositHead => d !== null);
    const last = page.data.at(-1)?.id;
    return { access: "granted", ok: true, deposits, unreadable: page.data.length - deposits.length, next: page.has_more && isDepositId(last) ? last : null, testMode: !livemode };
  } catch (err) {
    logReadFailure("deposits_list_failed", studio.id, stripeErrorFields(err));
    return unavailable("read_failed");
  }
}

async function readEntries(stripe: Stripe, accountId: string, depositId: string): Promise<DepositEntry[] | "too_many" | "unreadable"> {
  const entries: DepositEntry[] = [];
  let after: string | undefined;
  for (let call = 0; call < MAX_ENTRY_CALLS; call++) {
    const page = await stripe.balanceTransactions.list(
      { payout: depositId, limit: ENTRIES_PER_CALL, expand: ["data.source"], ...(after ? { starting_after: after } : {}) },
      { stripeAccount: accountId, ...READ_LIMITS },
    );
    for (const raw of page.data) {
      const entry = parseDepositEntry(raw);
      if (!entry) return "unreadable";
      entries.push(entry);
    }
    if (!page.has_more) return entries;
    after = page.data.at(-1)?.id;
    if (!after) return "unreadable";
  }
  return "too_many";
}

type AttemptRow = { client_id: string | null; amount_cents: number | null; currency: string | null; status: string | null; refund_status: string | null; refund_amount_cents: number | null; stripe_charge_id: string | null };
type AttemptRefundRow = { client_id: string | null; refund_amount_cents: number | null; currency: string | null; refund_status: string | null; stripe_refund_status: string | null; stripe_refund_id: string | null };
type RefundRow = { attempt_id: string | null; amount_cents: number | null; currency: string | null; status: string | null; stripe_refund_status: string | null; stripe_refund_id: string | null };
type ReviewRow = { attempt_id: string | null; amount_cents: number | null; currency: string | null; stripe_refund_status: string | null; resolved_at: string | null; stripe_refund_id: string | null };

const failedInStripe = (status: string | null) => status === "failed" || status === "canceled";

// Constraint: after a later full refund in Stripe, the row says refunded but keeps the failed refund's own id.
function refundState(status: string | null, stripeStatus: string | null): HoneMoneyState {
  if (failedInStripe(stripeStatus)) return "failed";
  return status === "succeeded" ? "done" : status === "failed" ? "failed" : "not_done";
}

function reviewState(r: ReviewRow): HoneMoneyState {
  if (failedInStripe(r.stripe_refund_status)) return "failed";
  return r.resolved_at === null ? "to_confirm" : "done";
}

function fullyRefunded(r: AttemptRow): boolean {
  return r.refund_status === "succeeded" && r.amount_cents !== null && (r.refund_amount_cents ?? r.amount_cents) === r.amount_cents;
}

export async function readHoneRecords(
  supabase: SupabaseClient,
  studioId: string,
  livemode: boolean,
  entries: readonly DepositEntry[],
): Promise<Map<string, HoneMoneyRecord> | null> {
  const checked = honeCheckedEntries(entries);
  const ids = [...new Set(checked.map((e) => e.sourceId).filter((id): id is string => id !== null))];
  const chargeIds = [...new Set([...ids, ...checked.map((e) => e.refundOf).filter((id): id is string => id !== null)])];
  const records = new Map<string, HoneMoneyRecord>();
  if (ids.length === 0) return records;
  const [payments, wholeRefunds, refunds, reviews] = await Promise.all([
    readInChunks<AttemptRow>(chargeIds, (chunk) =>
      supabase.from("payment_charge_attempts").select("client_id, amount_cents, currency, status, refund_status, refund_amount_cents, stripe_charge_id").eq("studio_id", studioId).eq("stripe_livemode", livemode).in("stripe_charge_id", chunk),
    ),
    readInChunks<AttemptRefundRow>(ids, (chunk) =>
      supabase.from("payment_charge_attempts").select("client_id, refund_amount_cents, currency, refund_status, stripe_refund_status, stripe_refund_id").eq("studio_id", studioId).eq("stripe_livemode", livemode).in("stripe_refund_id", chunk),
    ),
    readInChunks<RefundRow>(ids, (chunk) =>
      supabase.from("payment_refunds").select("attempt_id, amount_cents, currency, status, stripe_refund_status, stripe_refund_id").eq("studio_id", studioId).in("stripe_refund_id", chunk),
    ),
    readInChunks<ReviewRow>(ids, (chunk) =>
      supabase.from("payment_refund_reviews").select("attempt_id, amount_cents, currency, stripe_refund_status, resolved_at, stripe_refund_id").eq("studio_id", studioId).in("stripe_refund_id", chunk),
    ),
  ]);
  if (!payments.ok || !wholeRefunds.ok || !refunds.ok || !reviews.ok) return null;
  const attemptIds = [...new Set([...refunds.rows, ...reviews.rows].map((r) => r.attempt_id).filter((id): id is string => id !== null))];
  const owners = await readInChunks<{ id: string; client_id: string | null }>(attemptIds, (chunk) =>
    supabase.from("payment_charge_attempts").select("id, client_id").eq("studio_id", studioId).in("id", chunk),
  );
  if (!owners.ok) return null;
  const clientOfAttempt = new Map(owners.rows.map((r) => [r.id, r.client_id]));
  const ownerOf = (r: { attempt_id: string | null }) => (r.attempt_id ? clientOfAttempt.get(r.attempt_id) ?? null : null);

  for (const r of payments.rows) if (r.stripe_charge_id) records.set(r.stripe_charge_id, { sourceId: r.stripe_charge_id, cents: r.amount_cents, currency: r.currency, state: r.status === "succeeded" ? "done" : "not_done", clientId: r.client_id });
  for (const r of reviews.rows) if (r.stripe_refund_id) records.set(r.stripe_refund_id, { sourceId: r.stripe_refund_id, cents: r.amount_cents, currency: r.currency, state: reviewState(r), clientId: ownerOf(r) });
  for (const r of wholeRefunds.rows) if (r.stripe_refund_id) records.set(r.stripe_refund_id, { sourceId: r.stripe_refund_id, cents: r.refund_amount_cents, currency: r.currency, state: refundState(r.refund_status, r.stripe_refund_status), clientId: r.client_id });
  // Constraint: the refund ledger holds each refund on its own; the payment row may hold a running total.
  for (const r of refunds.rows) if (r.stripe_refund_id) records.set(r.stripe_refund_id, { sourceId: r.stripe_refund_id, cents: r.amount_cents, currency: r.currency, state: refundState(r.status, r.stripe_refund_status), clientId: ownerOf(r) });
  // Constraint: several refunds that return a whole payment are stored on the payment only, with no refund id.
  const paymentOf = new Map(payments.rows.map((r) => [r.stripe_charge_id, r]));
  for (const e of checked) {
    const payment = e.refundOf === null ? undefined : paymentOf.get(e.refundOf);
    if (e.sourceId === null || records.has(e.sourceId) || !payment || !fullyRefunded(payment)) continue;
    records.set(e.sourceId, { sourceId: e.sourceId, cents: null, currency: payment.currency, state: "payment_refunded", clientId: payment.client_id });
  }
  return records;
}

async function clientsBySource(supabase: SupabaseClient, studioId: string, records: ReadonlyMap<string, HoneMoneyRecord>): Promise<Record<string, { id: string; displayName: string | null }>> {
  const ids = [...new Set([...records.values()].map((r) => r.clientId).filter((id): id is string => id !== null))];
  const read = await readInChunks<{ id: string; name: string | null; preferred_name: string | null }>(ids, (chunk) =>
    supabase.from("clients").select("id, name, preferred_name").eq("studio_id", studioId).in("id", chunk),
  );
  const names = new Map(read.ok ? read.rows.map((r) => [r.id, clientDisplayName(r) || null]) : []);
  const out: Record<string, { id: string; displayName: string | null }> = {};
  for (const r of records.values()) if (r.clientId) out[r.sourceId] = { id: r.clientId, displayName: names.get(r.clientId) ?? null };
  return out;
}

export async function loadDeposit(viewer: Viewer, studio: { readonly id: string }, depositId: string): Promise<DepositRead> {
  if (viewer.role !== "owner" || !depositsEnabled()) return { access: "refused" };
  if (!isDepositId(depositId)) return { access: "granted", ok: false, reason: "not_found" };
  const c = await connect(studio.id);
  if (!("stripe" in c)) return c;
  const { stripe, accountId, livemode } = c;

  let head: DepositHead;
  let read: Awaited<ReturnType<typeof readEntries>>;
  try {
    const payout = await stripe.payouts.retrieve(depositId, {}, { stripeAccount: accountId, ...READ_LIMITS });
    if (payout.id !== depositId || payout.livemode !== livemode) return { access: "granted", ok: false, reason: "not_found" };
    const parsed = parseDepositHead(payout);
    if (!parsed) return unavailable("read_failed");
    head = parsed;
    if (head.breakdown !== "ready") return { access: "granted", ok: true, testMode: !livemode, head, detail: null };
    read = await readEntries(stripe, accountId, depositId);
  } catch (err) {
    if ((err as { code?: unknown } | null)?.code === "resource_missing") return { access: "granted", ok: false, reason: "not_found" };
    logReadFailure("deposit_read_failed", studio.id, stripeErrorFields(err));
    return unavailable("read_failed");
  }
  if (read === "too_many") return { access: "granted", ok: false, reason: "too_many_entries", head };
  if (read === "unreadable") return unavailable("read_failed");

  const entries = depositOwnEntries(head, read);
  const supabase = await createClient();
  const records = await readHoneRecords(supabase, studio.id, livemode, entries);
  return {
    access: "granted",
    ok: true,
    testMode: !livemode,
    head,
    detail: {
      explanation: explainDeposit(head, read),
      entries,
      check: records ? checkAgainstHone(entries, records) : null,
      clientOf: records ? await clientsBySource(supabase, studio.id, records) : {},
    },
  };
}
