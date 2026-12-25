import type Stripe from "stripe";
import { taxName, taxLines, TAX_RATES } from "./invoice-taxes";

export type MoneyFact = {
  kind: "payment" | "refund" | "refund_failed" | "dispute" | "dispute_won" | "stripe_fee";
  source_id: string;
  attempt_id: string;
  invoice_id: string;
  currency: string;
  total_cents: number;
  tax_cents: number | null;
  taxes: { place: string; tax: string; cents: number }[];
  tax_off: boolean;
  paid_until: string | null;
  happened_at: string;
};

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const INVOICE_READ = { expand: ["payments", TAX_RATES] };
const iso = (seconds: number) => new Date(seconds * 1000).toISOString();
const idOf = (value: string | { id: string } | null | undefined): string | null => (typeof value === "string" ? value : value?.id ?? null);

const intentsOf = (inv: Stripe.Invoice) => (inv.payments?.data ?? []).filter((p) => p.status === "paid").map((p) => idOf(p.payment.payment_intent)).filter((id) => id !== null);

export function paymentFact(inv: Stripe.Invoice, live: boolean): MoneyFact | null {
  const attempt = inv.parent?.subscription_details?.metadata?.hone_attempt_id ?? "";
  if (inv.livemode !== live || inv.status !== "paid" || !UUID.test(attempt) || inv.amount_paid === 0) return null;
  const lines = taxLines(inv).filter((line) => line.amount > 0);
  const known = inv.amount_paid === inv.total;
  const last = inv.lines.data.at(-1);
  return {
    kind: "payment", source_id: inv.id, attempt_id: attempt, invoice_id: inv.id, currency: inv.currency, total_cents: inv.amount_paid,
    tax_cents: known ? lines.reduce((sum, line) => sum + line.amount, 0) : null,
    taxes: known ? lines.map((line) => ({ place: line.tax?.split("/")[0] ?? "ZZ", tax: line.tax ? taxName(line.tax) : "Tax", cents: line.amount })) : [],
    tax_off: !inv.automatic_tax.enabled || inv.automatic_tax.status !== "complete",
    paid_until: last ? iso(last.period.end) : null, happened_at: iso(inv.status_transitions.paid_at ?? inv.created),
  };
}

function returned(paid: MoneyFact, kind: MoneyFact["kind"], source: string, cents: number, at: number, credit: Stripe.CreditNote | null): MoneyFact {
  const base = { ...paid, kind, source_id: source, total_cents: cents, tax_off: false, paid_until: null, happened_at: iso(at) };
  if (cents === paid.total_cents) return base;
  const tax = credit && credit.total === cents ? (credit.total_taxes ?? []).reduce((sum, part) => sum + part.amount, 0) : null;
  if (tax === null || (tax > 0 && paid.taxes.length !== 1)) return { ...base, tax_cents: tax, taxes: [] };
  return { ...base, tax_cents: tax, taxes: tax > 0 ? [{ ...paid.taxes[0]!, cents: tax }] : [] };
}

async function paidInvoice(stripe: Stripe, live: boolean, intent: string | null): Promise<MoneyFact | null> {
  if (!intent) return null;
  const [found] = (await stripe.invoicePayments.list({ payment: { type: "payment_intent", payment_intent: intent }, limit: 1 })).data;
  const invoice = idOf(found?.invoice);
  return invoice ? paymentFact(await stripe.invoices.retrieve(invoice, INVOICE_READ), live) : null;
}

export async function refundFacts(stripe: Stripe, live: boolean, refund: Stripe.Refund): Promise<MoneyFact[]> {
  const failed = refund.status === "failed" || refund.status === "canceled";
  if (refund.status !== "succeeded" && !failed) return [];
  const paid = await paidInvoice(stripe, live, idOf(refund.payment_intent));
  if (!paid) return [];
  let credit: Stripe.CreditNote | null = null;
  if (refund.amount !== paid.total_cents) {
    const notes = await stripe.creditNotes.list({ invoice: paid.invoice_id, limit: 100 });
    credit = notes.data.find((note) => (note.refunds ?? []).some((r) => idOf(r.refund as unknown as string | { id: string }) === refund.id)) ?? null;
  }
  const back = returned(paid, "refund", refund.id, refund.amount, refund.created, credit);
  return failed ? [back, { ...back, kind: "refund_failed" }] : [back];
}

export async function disputeFacts(stripe: Stripe, live: boolean, dispute: Stripe.Dispute): Promise<MoneyFact[]> {
  if (dispute.livemode !== live || dispute.balance_transactions.length === 0) return [];
  const paid = await paidInvoice(stripe, live, idOf(dispute.payment_intent));
  if (!paid) return [];
  return dispute.balance_transactions.map((txn) => returned(paid, txn.amount < 0 ? "dispute" : "dispute_won", dispute.id, dispute.amount, txn.created, null));
}

export async function feeFacts(stripe: Stripe, inv: Stripe.Invoice, paid: MoneyFact): Promise<MoneyFact[]> {
  const facts: MoneyFact[] = [];
  for (const id of intentsOf(inv)) {
    const intent = await stripe.paymentIntents.retrieve(id, { expand: ["latest_charge.balance_transaction"] });
    const charge = typeof intent.latest_charge === "object" ? intent.latest_charge : null;
    const txn = typeof charge?.balance_transaction === "object" ? charge.balance_transaction : null;
    if (txn) facts.push({ ...paid, kind: "stripe_fee", source_id: txn.id, currency: txn.currency, total_cents: txn.fee, tax_cents: 0, taxes: [], tax_off: false, paid_until: null });
  }
  return facts;
}

const isMoneyEvent = (type: string) => type === "invoice.paid" || type.startsWith("refund.") || type.startsWith("charge.dispute.");

export async function eventFacts(stripe: Stripe, live: boolean, event: { type: string; object: { id: string | null } }): Promise<MoneyFact[]> {
  const { id } = event.object;
  if (!id || !isMoneyEvent(event.type)) return [];
  if (event.type === "invoice.paid") {
    const inv = await stripe.invoices.retrieve(id, INVOICE_READ);
    const paid = paymentFact(inv, live);
    return paid ? [paid, ...(await feeFacts(stripe, inv, paid))] : [];
  }
  return event.type.startsWith("refund.") ? refundFacts(stripe, live, await stripe.refunds.retrieve(id)) : disputeFacts(stripe, live, await stripe.disputes.retrieve(id));
}

export async function readMoneySince(stripe: Stripe, live: boolean, since: number, save: (facts: MoneyFact[]) => Promise<void>): Promise<void> {
  const created = { gte: since };
  for await (const inv of stripe.invoices.list({ status: "paid", created, limit: 50, expand: ["data.payments", "data." + TAX_RATES] })) {
    const paid = paymentFact(inv, live);
    if (paid) await save([paid, ...(await feeFacts(stripe, inv, paid))]);
  }
  for await (const refund of stripe.refunds.list({ created, limit: 100 })) await save(await refundFacts(stripe, live, refund));
  for await (const dispute of stripe.disputes.list({ created, limit: 100 })) await save(await disputeFacts(stripe, live, dispute));
}
