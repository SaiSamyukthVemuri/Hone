#!/usr/bin/env node
// Constraint: recorders refuse a cancel made during a hold; bind and new_studio must replay it (D-S1).
import path from "node:path";
import { fileURLToPath } from "node:url";

export const STRIPE_API_VERSION = "2026-04-22.dahlia";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RESOLVED = new Set(["bound_existing", "provisioned"]);
const USAGE = [
  "usage: resolve-held-signup.mjs --attempt <uuid> --action bind --studio <uuid> --actor <name> [--subscription sub_...]",
  "       resolve-held-signup.mjs --attempt <uuid> --action new_studio --actor <name> [--subscription sub_...]",
  "       resolve-held-signup.mjs --attempt <uuid> --action release --actor <name>",
  "       resolve-held-signup.mjs --attempt <uuid> --reconcile-only [--subscription sub_...]",
  "env: NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, HONE_BILLING_STRIPE_SECRET_KEY (sk_test_ for test mode, sk_live_ for live mode)",
  "exit: 0 resolved and replayed or released; 1 refused or replay not recorded (rerun --reconcile-only); 2 bad input or foreign subscription, nothing written",
].join("\n");

export function parseArgs(argv) {
  const opts = { attempt: null, action: null, studio: null, actor: null, subscription: undefined, reconcileOnly: false };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === "--reconcile-only") { opts.reconcileOnly = true; continue; }
    const value = argv[++i];
    if (value === undefined) throw new Error(`${flag} needs a value`);
    if (flag === "--attempt") opts.attempt = value;
    else if (flag === "--action") opts.action = value;
    else if (flag === "--studio") opts.studio = value;
    else if (flag === "--actor") opts.actor = value;
    else if (flag === "--subscription") opts.subscription = value;
    else throw new Error(`unknown argument ${flag}`);
  }
  if (!UUID.test(opts.attempt ?? "")) throw new Error("--attempt must be the attempt uuid");
  if (opts.subscription !== undefined && !/^sub_\w+$/.test(opts.subscription)) throw new Error("--subscription must be a sub_ id");
  if (opts.action === "release" && opts.subscription !== undefined)
    throw new Error("--subscription is refused for release: it checks the attempt's only subscription at Stripe");
  if (opts.reconcileOnly) {
    if (opts.action || opts.studio || opts.actor) throw new Error("--reconcile-only takes only --attempt and --subscription");
    return opts;
  }
  if (!["bind", "new_studio", "release"].includes(opts.action)) throw new Error("--action must be bind, new_studio or release");
  if ((opts.action === "bind") !== (opts.studio !== null) || (opts.studio !== null && !UUID.test(opts.studio)))
    throw new Error("--studio (a uuid) is required for bind and refused otherwise");
  if (!opts.actor || opts.actor.trim().length === 0 || opts.actor.length > 200) throw new Error("--actor is required");
  return opts;
}

export function scheduledEnd(sub) {
  const end = sub.cancel_at ?? (sub.cancel_at_period_end ? sub.items[0]?.current_period_end ?? null : null);
  return end === null ? null : new Date(end * 1000).toISOString();
}

export function billingLivemodeFromKey(key) {
  if (typeof key === "string" && key.startsWith("sk_test_")) return false;
  if (typeof key === "string" && key.startsWith("sk_live_")) return true;
  throw new Error("HONE_BILLING_STRIPE_SECRET_KEY must be a Stripe secret key (sk_test_ or sk_live_).");
}

function belongs(sub, attempt, id, live) {
  return !!sub && sub.id === id && sub.livemode === live && sub.metadata?.hone_attempt_id === attempt &&
    UUID.test(sub.metadata?.hone_user_id ?? "") && typeof sub.customer === "string" && sub.customer.length > 0;
}

async function findOwnSubscription(opts, deps) {
  if (opts.subscription) {
    const sub = await deps.retrieveSubscription(opts.subscription);
    return belongs(sub, opts.attempt, opts.subscription, deps.live === true) ? sub : null;
  }
  const found = await deps.findSubscription(opts.attempt);
  return found.length === 1 && belongs(found[0], opts.attempt, found[0].id, deps.live === true) ? found[0] : null;
}

async function replay(attempt, subscriptionId, deps) {
  const readAt = new Date(deps.now());
  readAt.setUTCMilliseconds(0);
  const sub = await deps.retrieveSubscription(subscriptionId);
  if (!belongs(sub, attempt, subscriptionId, deps.live === true)) return "subscription_mismatch";
  const ids = { p_subscription: sub.id, p_customer: sub.customer, p_attempt: attempt, p_user: sub.metadata.hone_user_id };
  if (sub.status === "canceled")
    return (await deps.recordCancellation(ids)) ? "canceled_recorded" : "unrecorded";
  const recorded = await deps.recordSchedule({ ...ids, p_cancel_at: scheduledEnd(sub), p_event_at: readAt.toISOString() });
  return recorded ? "schedule_recorded" : "unrecorded";
}

export async function resolveHeldSignup(opts, deps) {
  if (opts.action === "release" && opts.subscription) return { outcome: "subscription_mismatch", reconcile: null, exitCode: 2 };
  const own = await findOwnSubscription(opts, deps);
  if (!own) return { outcome: "subscription_mismatch", reconcile: null, exitCode: 2 };
  if (opts.action === "release") {
    const confirmed = await deps.retrieveSubscription(own.id);
    if (!belongs(confirmed, opts.attempt, own.id, deps.live === true) ||
        confirmed.customer !== own.customer || confirmed.metadata.hone_user_id !== own.metadata.hone_user_id)
      return { outcome: "subscription_mismatch", reconcile: null, exitCode: 2 };
    if (confirmed.status !== "canceled" || own.status !== "canceled") return { outcome: "subscription_not_canceled", reconcile: null, subscription: own.id, exitCode: 1 };
    try {
      await deps.readReleasePayments({ subscription: own.id, customer: own.customer, live: deps.live === true });
    } catch {
      return { outcome: "payment_not_refunded", reconcile: null, subscription: own.id, exitCode: 1 };
    }
    const outcome = await deps.resolve({ p_attempt: opts.attempt, p_action: "release", p_studio: null, p_actor: opts.actor });
    return { outcome, reconcile: null, subscription: own.id, exitCode: outcome === "released" ? 0 : 1 };
  }
  let outcome = "reconcile_only";
  if (!opts.reconcileOnly) {
    // Constraint: Search results can lag cancellation. Recheck the exact ID before granting access.
    const current = opts.subscription ? own : await deps.retrieveSubscription(own.id);
    if (!belongs(current, opts.attempt, own.id, deps.live === true) ||
        current.customer !== own.customer || current.metadata.hone_user_id !== own.metadata.hone_user_id)
      return { outcome: "subscription_mismatch", reconcile: null, exitCode: 2 };
    if (current.status === "canceled")
      return { outcome: "subscription_canceled", reconcile: null, exitCode: 2 };
    outcome = await deps.resolve({ p_attempt: opts.attempt, p_action: opts.action, p_studio: opts.studio, p_actor: opts.actor });
    if (!RESOLVED.has(outcome)) return { outcome, reconcile: null, exitCode: outcome === "released" ? 0 : 1 };
  }
  const reconcile = await replay(opts.attempt, own.id, deps);
  return { outcome, reconcile, subscription: own.id, exitCode: reconcile.endsWith("_recorded") ? 0 : 1 };
}

function objectId(object) {
  return typeof object === "string" ? object : object?.id;
}

async function* completePages(list) {
  const seen = new Set();
  let startingAfter;
  for (;;) {
    const page = await list(startingAfter ? { starting_after: startingAfter } : {});
    if (!Array.isArray(page.data) || typeof page.has_more !== "boolean" || (page.has_more && !page.data.length)) {
      throw new Error("Incomplete billing evidence");
    }
    for (const item of page.data) {
      if (!item.id || seen.has(item.id)) throw new Error("Repeated billing evidence");
      seen.add(item.id);
      yield item;
    }
    if (!page.has_more) return;
    startingAfter = page.data.at(-1).id;
  }
}

async function readRefundedCollection(stripe, binding, invoice, payment) {
  const intentId = objectId(payment.payment?.payment_intent);
  if (payment.payment?.type !== "payment_intent" || !intentId || payment.status !== "paid" ||
      payment.livemode !== binding.live || objectId(payment.invoice) !== invoice.id ||
      payment.currency !== invoice.currency || !Number.isSafeInteger(payment.amount_paid) || payment.amount_paid <= 0) {
    throw new Error("Invoice payment could not be verified");
  }
  const [intent, allocations] = await Promise.all([
    stripe.paymentIntents.retrieve(intentId),
    stripe.invoicePayments.list({ payment: { type: "payment_intent", payment_intent: intentId }, limit: 2 }),
  ]);
  const sole = allocations.data?.[0];
  const charge = objectId(intent.latest_charge);
  if (!charge || intent.id !== intentId || intent.status !== "succeeded" || intent.livemode !== binding.live ||
      objectId(intent.customer) !== binding.customer || intent.currency !== invoice.currency ||
      intent.amount_received !== payment.amount_paid ||
      allocations.has_more !== false || allocations.data?.length !== 1 || sole.id !== payment.id ||
      sole.livemode !== binding.live || sole.status !== "paid" || sole.currency !== invoice.currency ||
      objectId(sole.invoice) !== invoice.id || sole.amount_paid !== payment.amount_paid ||
      sole.payment?.type !== "payment_intent" || objectId(sole.payment.payment_intent) !== intentId) {
    throw new Error("Invoice payment allocation is ambiguous");
  }
  const refunds = [];
  let refunded = 0;
  for await (const refund of completePages((cursor) => stripe.refunds.list({ charge, limit: 100, ...cursor }))) {
    if (refund.status !== "succeeded") continue;
    if (objectId(refund.charge) !== charge || objectId(refund.payment_intent) !== intentId ||
        refund.currency !== invoice.currency || !Number.isSafeInteger(refund.amount) || refund.amount <= 0) {
      throw new Error("Refund did not match the collected payment");
    }
    refunded += refund.amount;
    refunds.push({ id: refund.id, amount: refund.amount });
  }
  if (refunded !== payment.amount_paid) throw new Error("Collection is not fully refunded");
  return { invoice: invoice.id, payment: payment.id, intent: intentId, charge, currency: invoice.currency,
    collected: payment.amount_paid, refunds };
}

export async function readReleasePayments(stripe, binding) {
  const evidence = [];
  for await (const invoice of completePages((cursor) => stripe.invoices.list({ subscription: binding.subscription, limit: 100, ...cursor }))) {
    if (invoice.livemode !== binding.live || objectId(invoice.customer) !== binding.customer ||
        objectId(invoice.parent?.subscription_details?.subscription) !== binding.subscription ||
        !Number.isSafeInteger(invoice.amount_paid) || invoice.amount_paid < 0) throw new Error("Invoice binding could not be verified");
    let collected = 0;
    for await (const payment of completePages((cursor) => stripe.invoicePayments.list({
      invoice: invoice.id, status: "paid", limit: 100, ...cursor,
    }))) {
      const verified = await readRefundedCollection(stripe, binding, invoice, payment);
      collected += verified.collected;
      evidence.push(verified);
    }
    if (collected !== invoice.amount_paid) throw new Error("Invoice collection is incomplete");
  }
  if (!evidence.length) throw new Error("No collected payment found");
  return evidence;
}

function normalise(s) {
  return {
    id: s.id, status: s.status, customer: typeof s.customer === "string" ? s.customer : s.customer?.id ?? "",
    livemode: s.livemode, cancel_at: s.cancel_at ?? null, cancel_at_period_end: s.cancel_at_period_end,
    metadata: { ...(s.metadata ?? {}) },
    items: (s.items?.data ?? []).map((item) => ({ current_period_end: item.current_period_end ?? null })),
  };
}

async function liveDeps(env) {
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
  const stripeKey = env.HONE_BILLING_STRIPE_SECRET_KEY ?? "";
  if (!url || !serviceKey) throw new Error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required");
  const live = billingLivemodeFromKey(stripeKey);
  const { createClient } = await import("@supabase/supabase-js");
  const { default: Stripe } = await import("stripe");
  const db = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const stripe = new Stripe(stripeKey, { apiVersion: STRIPE_API_VERSION });
  const rpc = async (name, args) => {
    const { data, error } = await db.rpc(name, args);
    if (error) throw new Error(`${name} failed: ${error.message}`);
    return data;
  };
  return {
    live,
    resolve: (args) => rpc("resolve_held_hone_signup", args),
    readReleasePayments: (binding) => readReleasePayments(stripe, binding),
    recordCancellation: async (args) => (await rpc("record_hone_subscription_canceled", args)) === true,
    recordSchedule: async (args) => (await rpc("record_hone_cancel_schedule", args)) === true,
    retrieveSubscription: async (id) => normalise(await stripe.subscriptions.retrieve(id)),
    findSubscription: async (attempt) => {
      const res = await stripe.subscriptions.search({ query: `metadata['hone_attempt_id']:'${attempt}'`, limit: 2 });
      return res.data.map(normalise);
    },
    now: () => new Date().toISOString(),
  };
}

async function main(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (error) {
    console.error(String(error instanceof Error ? error.message : error));
    console.error(USAGE);
    return 2;
  }
  const result = await resolveHeldSignup(opts, await liveDeps(process.env));
  console.log(JSON.stringify({ attempt_id: opts.attempt, ...result }));
  return result.exitCode;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) process.exit(await main(process.argv.slice(2)));
