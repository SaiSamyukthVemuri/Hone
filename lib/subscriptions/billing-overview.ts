import type Stripe from "stripe";
import { planPriceOf, type PlanPrice, type SubscriptionEnv } from "./plans";
import { hostedInvoiceUrl, invoicePdfUrl } from "./hosted-invoice-url";

export type InvoiceRow = {
  id: string;
  date: number;
  total: number;
  tax: number;
  credited: number | null;
  postPaymentNote?: boolean;
  balanceApplied?: number;
  amountPaid?: number;
  refunded?: number | null;
  currency: string;
  status: "paid" | "open" | "uncollectible" | "void";
  pdf: string | null;
  hosted: string | null;
  payable: boolean;
  former: boolean;
};

export type InvoicePage = { rows: InvoiceRow[]; next: string | null };

type AmountDue = { amount: number; currency: string; nextAttempt: number | null };

export type PaymentRecovery =
  | ({ state: "due" } & AmountDue)
  | { state: "void"; newer: ({ id: string; hosted: string } & AmountDue) | null }
  | { state: "settled" };

function ref(value: string | { id: string } | null | undefined) {
  return typeof value === "string" ? value : value?.id;
}

function requireOwnInvoice(invoice: Stripe.Invoice, customer: string, subscription: string | null, live: boolean) {
  if (invoice.livemode !== live || ref(invoice.customer) !== customer ||
      (subscription !== null && ref(invoice.parent?.subscription_details?.subscription) !== subscription)) {
    throw new Error("Unexpected billing invoice");
  }
}

function isPayable(invoice: Stripe.Invoice) {
  return (invoice.status === "open" || invoice.status === "uncollectible") && invoice.amount_remaining > 0;
}

function amountDue(invoice: Stripe.Invoice): AmountDue {
  return { amount: invoice.amount_remaining, currency: invoice.currency, nextAttempt: invoice.next_payment_attempt ?? null };
}

function monthlyRate(sub: Stripe.Subscription, env: SubscriptionEnv): PlanPrice | null {
  const { data, has_more } = sub.items;
  if (has_more !== false || data.length !== 1 || data[0]?.quantity !== 1) return null;
  const price = data[0].price;
  if (price?.type !== "recurring" || price.livemode !== sub.livemode || price.currency !== "usd" ||
      sub.currency !== price.currency || price.billing_scheme !== "per_unit" || price.transform_quantity ||
      price.recurring?.interval !== "month" || price.recurring.interval_count !== 1 ||
      price.recurring.usage_type !== "licensed" || !price.id) return null;
  if (price.id === env.HONE_STRIPE_PRICE_SOLO && price.id === env.HONE_STRIPE_PRICE_STUDIO) return null;
  const known = planPriceOf(price.id, env);
  if (!known || price.unit_amount !== known.amount) return null;
  const decimal = price.unit_amount_decimal;
  return decimal == null || decimal.toString().replace(/\.0+$/, "") === String(known.amount) ? known : null;
}

export async function readBillingProfile(stripe: Stripe, customerId: string, subscriptionId: string, live: boolean, env: SubscriptionEnv = {}) {
  const [customer, sub] = await Promise.all([
    stripe.customers.retrieve(customerId, { expand: ["invoice_settings.default_payment_method", "tax_ids"] }),
    stripe.subscriptions.retrieve(subscriptionId, { expand: ["default_payment_method"] }),
  ]);
  if (customer.deleted || customer.livemode !== live || customer.id !== customerId ||
      sub.livemode !== live || sub.id !== subscriptionId || ref(sub.customer) !== customerId) {
    throw new Error("Unexpected billing profile");
  }
  const method = sub.default_payment_method ?? (sub.default_source ? null : customer.invoice_settings.default_payment_method);
  const hasMethod = Boolean(method || sub.default_source || customer.default_source);
  let card = null;
  if (method && typeof method !== "string") {
    if (method.livemode !== live || ref(method.customer) !== customerId) throw new Error("Unexpected billing method");
    if (method.type === "card" && method.card) {
      const { brand, last4, exp_month, exp_year } = method.card;
      card = { brand, last4, expires: String(exp_month).padStart(2, "0") + "/" + exp_year };
    }
  }
  const item = sub.items.data[0];
  const end = sub.cancel_at ?? (sub.cancel_at_period_end ? item?.current_period_end : null);
  const renews = sub.status === "active" && sub.collection_method === "charge_automatically" &&
    !sub.pause_collection && !end && !sub.cancel_at_period_end && sub.items.data.length === 1
    ? item?.current_period_end : null;
  const taxIds = customer.tax_ids?.data.map(tax => {
    if (ref(tax.customer) !== customerId || tax.livemode !== live) throw new Error("Unexpected tax ID");
    return { type: tax.type.toUpperCase().replaceAll("_", " "), last4: tax.value.slice(-4) };
  });
  const rate = monthlyRate(sub, env);
  return { card, hasMethod, ends: end ?? null, renews: renews ?? null, taxIds: taxIds ?? null,
    monthly: rate?.amount ?? null, monthlyPlan: rate?.plan ?? null };
}

function appliedBalance(invoice: Stripe.Invoice): number | undefined {
  const { starting_balance: start, ending_balance: end, pre_payment_credit_notes_amount: notes, amount_paid: paid, total } = invoice;
  if (end == null || ![start, end, notes, total].every(Number.isSafeInteger) || notes < 0) return;
  if (end < Math.min(0, start) || end > Math.max(0, start)) return;
  const applied = end - start;
  if (applied !== 0 && Number.isSafeInteger(paid + applied) && paid + applied + notes === total) return applied;
}

// Constraint: a Stripe customer belongs to one studio, also after a restart (0387).
async function invoiceRefund(stripe: Stripe, invoice: Stripe.Invoice): Promise<number | null> {
  const payments = invoice.payments;
  if (!payments || payments.has_more !== false || !Array.isArray(payments.data)) return null;
  const paid = payments.data.filter(p => p.status === "paid");
  if (paid.length !== 1) return null;
  const p = paid[0];
  const intent = ref(p.payment.payment_intent);
  if (!intent || p.payment.type !== "payment_intent" || ref(p.invoice) !== invoice.id || p.livemode !== invoice.livemode ||
      p.currency !== invoice.currency || p.amount_paid !== invoice.amount_paid) return null;
  const refunds = await stripe.refunds.list({ payment_intent: intent, limit: 100 });
  if (refunds.has_more !== false || !Array.isArray(refunds.data) || refunds.data.length > 100) return null;
  let total = 0;
  const seen = new Set<string>();
  for (const refund of refunds.data) {
    if (typeof refund.id !== "string" || !refund.id.trim() || refund.id !== refund.id.trim() || seen.has(refund.id)) return null;
    seen.add(refund.id);
    if (ref(refund.payment_intent) !== intent || refund.currency !== invoice.currency) return null;
    if (refund.status === "failed" || refund.status === "canceled" || refund.status === "pending" || refund.status === "requires_action") continue;
    if (refund.status !== "succeeded") return null;
    if (!Number.isSafeInteger(refund.amount) || refund.amount <= 0) return null;
    total += refund.amount;
  }
  return total <= invoice.amount_paid ? total : null;
}

export function isInvoiceCursor(value: unknown): value is string {
  return typeof value === "string" && /^in_[A-Za-z0-9_]{1,120}$/.test(value);
}

export async function readBillingInvoices(stripe: Stripe, customer: string, subscription: string, live: boolean, after?: string): Promise<InvoicePage> {
  const list = await stripe.invoices.list({ customer, limit: 6, expand: ["data.payments"], ...(after && { starting_after: after }) });
  if (typeof list.has_more !== "boolean" || !Array.isArray(list.data) || list.data.length > 6 || (list.has_more && !list.data.length)) {
    throw new Error("Incomplete billing history");
  }
  const seen = new Set<string>();
  const rows: InvoiceRow[] = [];
  for (const invoice of list.data) {
    if (!isInvoiceCursor(invoice.id) || invoice.id === after || seen.has(invoice.id)) throw new Error("Unexpected billing invoice");
    seen.add(invoice.id);
    const of = ref(invoice.parent?.subscription_details?.subscription);
    requireOwnInvoice(invoice, customer, null, live);
    if (!of || !invoice.status || invoice.status === "draft") continue;
    const before = invoice.pre_payment_credit_notes_amount;
    const afterPayment = invoice.post_payment_credit_notes_amount;
    const validNotes = Number.isSafeInteger(before) && before >= 0 && Number.isSafeInteger(afterPayment) &&
      afterPayment >= 0 && Number.isSafeInteger(before + afterPayment);
    rows.push({
      id: invoice.id, date: invoice.effective_at ?? invoice.created, total: invoice.total,
      tax: (invoice.total_taxes ?? []).reduce((sum, line) => sum + line.amount, 0),
      credited: validNotes ? before + afterPayment : null,
      postPaymentNote: validNotes && afterPayment > 0,
      currency: invoice.currency, status: invoice.status, pdf: invoicePdfUrl(invoice.invoice_pdf ?? null),
      hosted: hostedInvoiceUrl(invoice.hosted_invoice_url ?? null),
      payable: isPayable(invoice),
      former: of !== subscription,
    });
  }
  await Promise.all(rows.map(async row => {
    if (row.status !== "paid") return;
    const invoice = list.data.find(item => item.id === row.id);
    if (!invoice || !Number.isSafeInteger(invoice.amount_paid) || invoice.amount_paid < 0) {
      row.refunded = null;
      return;
    }
    row.amountPaid = invoice.amount_paid;
    row.balanceApplied = appliedBalance(invoice);
    if (row.amountPaid > 0) row.refunded = await invoiceRefund(stripe, invoice).catch(() => null);
  }));
  return { rows, next: list.has_more ? list.data.at(-1)?.id ?? null : null };
}

function validInvoiceTime(seconds: unknown): seconds is number {
  return typeof seconds === "number" && Number.isSafeInteger(seconds) && seconds > 0 && Number.isFinite(new Date(seconds * 1000).getTime());
}

function completeRenewal(invoice: Stripe.Invoice): boolean {
  if (invoice.status === "draft" || invoice.status === "void") return true;
  if (!Number.isSafeInteger(invoice.amount_remaining) || invoice.amount_remaining < 0) return false;
  if (invoice.status === "paid") {
    const paid = invoice.status_transitions?.paid_at;
    return invoice.amount_remaining === 0 && validInvoiceTime(paid) && paid >= invoice.created;
  }
  return (invoice.status === "open" || invoice.status === "uncollectible") &&
    typeof invoice.currency === "string" && /^[a-z]{3}$/.test(invoice.currency) &&
    (invoice.next_payment_attempt === null || validInvoiceTime(invoice.next_payment_attempt));
}

// Constraint: report a failed replacement check without inviting payment on an already verified void.
export class VoidRecoveryError extends Error {
  constructor() {
    super("Unexpected billing invoice");
  }
}

// Constraint: only a paid renewal created after a voided invoice clears it at Hone (renewal-voids.ts).
async function readVoidRecovery(stripe: Stripe, voided: Stripe.Invoice, customer: string, subscription: string, live: boolean): Promise<PaymentRecovery> {
  // Constraint: keep the known void when a partial history cannot establish which invoice, if any, to pay next.
  const review = { state: "void", newer: null } as const;
  const voidedAt = voided.status_transitions?.voided_at;
  if (!validInvoiceTime(voided.created) || !validInvoiceTime(voidedAt) || voidedAt < voided.created) return review;

  const limit = 100;
  const list = await stripe.invoices.list({ customer, subscription, created: { gt: voided.created }, limit }).catch(() => null);
  if (!list || list.has_more !== false || !Array.isArray(list.data) || list.data.length > limit) return review;
  const ids = new Set([voided.id]);
  const later: Stripe.Invoice[] = [];
  for (const invoice of list.data) {
    if (!invoice) return review;
    requireOwnInvoice(invoice, customer, subscription, live);
    if (!isInvoiceCursor(invoice.id) || ids.has(invoice.id) || !validInvoiceTime(invoice.created) ||
        invoice.created <= voided.created || typeof invoice.billing_reason !== "string" || !invoice.billing_reason) return review;
    ids.add(invoice.id);
    if (invoice.billing_reason !== "subscription_cycle") continue;
    if (!completeRenewal(invoice)) return review;
    later.push(invoice);
  }
  if (later.some(invoice => invoice.status === "paid" && (invoice.status_transitions?.paid_at ?? 0) >= voidedAt)) return { state: "settled" };
  later.sort((a, b) => a.created - b.created);
  for (const invoice of later) {
    const hosted = hostedInvoiceUrl(invoice.hosted_invoice_url ?? null);
    if (hosted && isPayable(invoice)) return { state: "void", newer: { id: invoice.id, hosted, ...amountDue(invoice) } };
  }
  return review;
}

export async function readPaymentRecovery(stripe: Stripe, customer: string, subscription: string, invoiceId: string, live: boolean): Promise<PaymentRecovery> {
  const invoice = await stripe.invoices.retrieve(invoiceId);
  requireOwnInvoice(invoice, customer, subscription, live);
  if (invoice.id !== invoiceId) throw new Error("Unexpected billing invoice");
  if (invoice.status === "paid") return { state: "settled" };
  if (invoice.status === "void") {
    return readVoidRecovery(stripe, invoice, customer, subscription, live).catch(() => {
      throw new VoidRecoveryError();
    });
  }
  if (!isPayable(invoice)) throw new Error("Unexpected billing invoice state");
  return { state: "due", ...amountDue(invoice) };
}
