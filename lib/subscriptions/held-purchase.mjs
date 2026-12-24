// Constraint: recorders refuse a cancel made during a hold; bind and new_studio must replay it (D-S1).
// Constraint: plain JavaScript, because the operator script runs it with node and Admin runs it in the app.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RESOLVED = new Set(["bound_existing", "provisioned"]);

export function scheduledEnd(sub) {
  const end = sub.cancel_at ?? (sub.cancel_at_period_end ? sub.items[0]?.current_period_end ?? null : null);
  return end === null ? null : new Date(end * 1000).toISOString();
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
