import type Stripe from "stripe";
import { termsOfCoupon } from "./agreed-price";
import { hostedInvoiceUrl, invoicePdfUrl } from "./hosted-invoice-url";

export type InvoiceRow = {
  id: string;
  date: number;
  total: number;
  tax: number;
  credited: number;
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

// Constraint: read only when there is a discount, so a normal page needs no extra right on the key.
async function readAgreedPrice(stripe: Stripe, sub: Stripe.Subscription) {
  if (!sub.discounts?.length) return null;
  const { discounts } = await stripe.subscriptions.retrieve(sub.id, { expand: ["discounts"] });
  const [discount] = discounts;
  const terms = discounts.length === 1 && typeof discount !== "string" ? termsOfCoupon(ref(discount.source.coupon)) : null;
  return terms && typeof discount !== "string" ? { plan: terms.plan, until: discount.end } : null;
}

export async function readBillingProfile(stripe: Stripe, customerId: string, subscriptionId: string, live: boolean) {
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
  const agreed = await readAgreedPrice(stripe, sub);
  const taxIds = customer.tax_ids?.data.map(tax => {
    if (ref(tax.customer) !== customerId || tax.livemode !== live) throw new Error("Unexpected tax ID");
    return { type: tax.type.toUpperCase().replaceAll("_", " "), last4: tax.value.slice(-4) };
  });
  return { card, hasMethod, ends: end ?? null, renews: renews ?? null, taxIds: taxIds ?? null, agreed };
}

// Constraint: a Stripe customer belongs to one studio, also after a restart (0387).
export async function readBillingInvoices(stripe: Stripe, customer: string, subscription: string, live: boolean, after?: string): Promise<InvoicePage> {
  const list = await stripe.invoices.list({ customer, limit: 6, ...(after && { starting_after: after }) });
  const rows: InvoiceRow[] = [];
  for (const invoice of list.data) {
    const of = ref(invoice.parent?.subscription_details?.subscription);
    requireOwnInvoice(invoice, customer, null, live);
    if (!of || !invoice.status || invoice.status === "draft") continue;
    rows.push({
      id: invoice.id, date: invoice.effective_at ?? invoice.created, total: invoice.total,
      tax: (invoice.total_taxes ?? []).reduce((sum, line) => sum + line.amount, 0),
      credited: invoice.pre_payment_credit_notes_amount + invoice.post_payment_credit_notes_amount,
      currency: invoice.currency, status: invoice.status, pdf: invoicePdfUrl(invoice.invoice_pdf ?? null),
      hosted: hostedInvoiceUrl(invoice.hosted_invoice_url ?? null),
      payable: isPayable(invoice),
      former: of !== subscription,
    });
  }
  return { rows, next: list.has_more ? list.data.at(-1)?.id ?? null : null };
}

// Constraint: only a paid renewal created after a voided invoice clears it at Hone (renewal-voids.ts).
async function readVoidRecovery(stripe: Stripe, voided: Stripe.Invoice, customer: string, subscription: string, live: boolean): Promise<PaymentRecovery> {
  const list = await stripe.invoices.list({ customer, subscription, created: { gt: voided.created }, limit: 100 });
  for (const invoice of list.data) requireOwnInvoice(invoice, customer, subscription, live);
  const later = list.data.filter(invoice => invoice.billing_reason === "subscription_cycle").sort((a, b) => a.created - b.created);
  const voidedAt = voided.status_transitions?.voided_at ?? Infinity;
  if (later.some(invoice => invoice.status === "paid" && (invoice.status_transitions?.paid_at ?? 0) >= voidedAt)) return { state: "settled" };
  for (const invoice of later) {
    const hosted = hostedInvoiceUrl(invoice.hosted_invoice_url ?? null);
    if (hosted && isPayable(invoice)) return { state: "void", newer: { id: invoice.id, hosted, ...amountDue(invoice) } };
  }
  return { state: "void", newer: null };
}

export async function readPaymentRecovery(stripe: Stripe, customer: string, subscription: string, invoiceId: string, live: boolean): Promise<PaymentRecovery> {
  const invoice = await stripe.invoices.retrieve(invoiceId);
  requireOwnInvoice(invoice, customer, subscription, live);
  if (invoice.id !== invoiceId) throw new Error("Unexpected billing invoice");
  if (invoice.status === "paid") return { state: "settled" };
  if (invoice.status === "void") return readVoidRecovery(stripe, invoice, customer, subscription, live);
  if (!isPayable(invoice)) throw new Error("Unexpected billing invoice state");
  return { state: "due", ...amountDue(invoice) };
}
